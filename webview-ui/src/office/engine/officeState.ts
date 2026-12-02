import type { ContextLimitBasis } from '../../../../core/src/messages.js';
import { pickDiversePalette } from '../../../../core/src/paletteUtils.js';
import type { CameraKey } from '../../agent-tycoon/camera.js';
import {
  carryAcrossFloors,
  doorsStep,
  drawElevators,
  type Elevator,
  elevatorLinks,
  findElevators,
  type FloorLinks,
  nearestOnFloor,
  rideStep,
  seatOffFloor,
  visitStep,
} from '../../agent-tycoon/elevator.js';
import { agtyWalkPace } from '../../agent-tycoon/ez/visuals.js';
import { endRest, restStep } from '../../agent-tycoon/lounge.js';
import type { HeldWalkKeys } from '../../agent-tycoon/walk.js';
import { floorRects } from '../../agent-tycoon/walk.js';
import {
  canQueueWalkStep,
  heldKeyboardWalkTarget,
  shouldReturnToSeat,
  walkDecision,
  walkStepOf,
  walkStepTarget,
} from '../../agent-tycoon/walk.js';
import {
  AUTO_ON_FACING_DEPTH,
  AUTO_ON_SIDE_DEPTH,
  BOARD_TYPE,
  CHARACTER_HIT_HALF_WIDTH,
  CHARACTER_HIT_HEIGHT,
  CHARACTER_SITTING_OFFSET_PX,
  CLASSIC_FIGURE_RISE,
  DISMISS_BUBBLE_FAST_FADE_SEC,
  FURNITURE_ANIM_INTERVAL_SEC,
  GREETER_ID,
  GREETER_TILE_MARGIN,
  INACTIVE_SEAT_TIMER_MIN_SEC,
  INACTIVE_SEAT_TIMER_RANGE_SEC,
  MAX_PET_ID_LENGTH,
  OWNER_CHARACTER_ID,
  OWNER_SPAWN_FROM_BOARD,
  OWNER_SPAWN_FROM_DOOR_ROWS,
  PET_HIT_HALF_WIDTH,
  PET_HIT_HEIGHT,
  WAITING_BUBBLE_DURATION_SEC,
} from '../../constants.js';
import { getAnimationFrames, getCatalogEntry, getOnStateType } from '../layout/furnitureCatalog.js';
import {
  createDefaultLayout,
  getBlockedTiles,
  layoutToFurnitureInstances,
  layoutToSeats,
  layoutToTileMap,
} from '../layout/layoutSerializer.js';
import { findPath, getWalkableTiles, isWalkable } from '../layout/tileMap.js';
import { getPetName, PET_SPECIES } from '../sprites/petSpriteData.js';
import { characterLift, getLoadedCharacterCount } from '../sprites/spriteData.js';
import type {
  Character,
  FurnitureInstance,
  OfficeLayout,
  Pet,
  PlacedFurniture,
  PlacedPet,
  Seat,
  TileType as TileTypeVal,
} from '../types.js';
import { CharacterState, Direction, PetState, TILE_SIZE } from '../types.js';
import { createCharacter, updateCharacter } from './characters.js';
import { advanceMatrixEffect, startMatrixEffect } from './matrixEffectState.js';
import { createPet, pickPetSpawn, updatePet } from './petEntity.js';
import { anchorTile, closestFreeSeat } from './seatPlacement.js';

/** Internal helper: facing-tile coords for a seat. Returns null for invalid direction. */
function seatFacingOffset(direction: Direction): { dCol: number; dRow: number } {
  if (direction === Direction.RIGHT) return { dCol: 1, dRow: 0 };
  if (direction === Direction.LEFT) return { dCol: -1, dRow: 0 };
  if (direction === Direction.DOWN) return { dCol: 0, dRow: 1 };
  return { dCol: 0, dRow: -1 };
}

/** Whether the office draws `ch` this frame, the one rule the canvas and its DOM overlays (plates,
 *  badges, bubbles: overlayPlacer.ts) share. agty (T-0041): one who went home is not drawn (its
 *  despawn still is); ELEVATOR: one inside the car is not drawn either. */
export const characterDrawn = (ch: Character): boolean =>
  (!ch.agtyAway || !!ch.matrixEffect) && !ch.agtyRide?.hidden;

export class OfficeState {
  layout: OfficeLayout;
  tileMap: TileTypeVal[][];
  seats: Map<string, Seat>;
  blockedTiles: Set<string>;
  furniture: FurnitureInstance[];
  walkableTiles: Array<{ col: number; row: number }>;
  /** agty (T-0027): where an idle character may wander (its own floor);
   *  every walkable tile when unset. */
  wanderTiles: ((ch: Character) => Array<{ col: number; row: number }>) | null = null;
  /** agty (ELEVATOR): each floor's elevator (null: one floor) and the links they give
   *  the pathfinder between floors. */
  agtyElevators: Elevator[] | null = null;
  agtyLinks: FloorLinks | null = null;
  private agtyDoorsMoving = false;
  /** agty (LOUNGE): a pantry machine's picture while somebody uses it (furniture uid -> the
   *  catalog type of its current state); absent: the idle picture the layout names. Read by the
   *  isometric view (C1: its machines play the same states). */
  readonly agtyPantry = new Map<string, string>();
  characters: Map<number, Character> = new Map();
  pets: Pet[] = [];
  /** Accumulated time for furniture animation frame cycling */
  furnitureAnimTimer = 0;
  private _selectedAgentId: number | null = null;
  /** Held movement directions for the character that began the current key walk. */
  private heldWalkKeys: HeldWalkKeys = [];
  /** The isometric view is drawn: held keys step along its screen directions (walkStepOf). */
  private heldWalkIso = false;
  private keyboardWalkAgentId: number | null = null;
  private readonly selectionListeners = new Set<(id: number | null) => void>();
  get selectedAgentId(): number | null {
    return this._selectedAgentId;
  }
  set selectedAgentId(id: number | null) {
    if (this._selectedAgentId === id) return;
    this._selectedAgentId = id;
    if (this._infoAgentId !== id) this._infoAgentId = null; // a sheet belongs to the selection it was opened for
    for (const listener of this.selectionListeners) listener(id);
  }
  private _infoAgentId: number | null = null;
  /** The phone: the selected character whose information sheet is open. A selection alone opens
   *  none (it would cover the walking pad); the desktop shows its inspector with the selection. */
  get infoAgentId(): number | null {
    return this._infoAgentId;
  }
  /** Open the selected character's sheet (`null` closes it, the selection stays). */
  setInfoAgent(id: number | null): void {
    const next = id !== null && id === this._selectedAgentId ? id : null;
    if (this._infoAgentId === next) return;
    this._infoAgentId = next;
    for (const listener of this.selectionListeners) listener(this._selectedAgentId);
  }
  /** Observe selectedAgentId changes. React (the card bars) subscribes so
   *  imperative canvas selection can drive card highlights — everything else
   *  about selection stays out of React state. Returns the unsubscribe. */
  subscribeSelection(listener: (id: number | null) => void): () => void {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  }
  cameraFollowId: number | null = null;
  hoveredAgentId: number | null = null;
  hoveredTile: { col: number; row: number } | null = null;
  /** Maps "parentId:toolId" → sub-agent character ID (negative) */
  subagentIdMap: Map<string, number> = new Map();
  /** Reverse lookup: sub-agent character ID → parent info */
  subagentMeta: Map<number, { parentAgentId: number; parentToolId: string }> = new Map();
  private nextSubagentId = -1;

  /**
   * directoryName → list of Area labels that Directory belongs to.
   * Populated by useExtensionMessages on `areaMappingsLoaded`. Consulted by
   * `findFreeSeat()` to bias new agents toward seats inside their Directory's Area.
   */
  areaMappings: Record<string, string[]> = {};

  /**
   * The first-run consent greeter, deliberately NOT in `characters`.
   *
   * `characters` means "agents": everything that iterates it — seat
   * assignment, palette diversity, the wander FSM, hit-testing, the seat
   * payload the webview persists — is asking an agent question the greeter has
   * no answer to. Holding it here instead of tagging it with a flag makes
   * every one of those loops correct by default, rather than correct as long
   * as each remembers an `isGreeter` guard. It is drawn because
   * `getCharacters()` appends it, and that is the only place it joins the
   * others.
   */
  greeter: Character | null = null;

  /** World-space point the camera drifts to while the greeter is up
   *  (the bubble overlay recomputes it every frame: the combined center of the
   *  character and its speech bubble). An explicit cameraFollowId outranks it. */
  greeterCameraTarget: { x: number; y: number } | null = null;
  /** Latched by a manual pan during the ask: the user took the camera, so the
   *  overlay's per-frame updates stop re-centering. Reset on spawn/despawn. */
  private greeterCameraCancelled = false;

  setAreaMappings(mappings: Record<string, string[]>): void {
    this.areaMappings = mappings;
  }

  constructor(layout?: OfficeLayout) {
    this.layout = layout || createDefaultLayout();
    this.tileMap = layoutToTileMap(this.layout);
    this.seats = layoutToSeats(this.layout.furniture);
    this.blockedTiles = getBlockedTiles(this.layout.furniture);
    this.furniture = layoutToFurnitureInstances(this.layout.furniture);
    this.walkableTiles = getWalkableTiles(this.tileMap, this.blockedTiles);
    // Pets are built last because they need walkableTiles populated for spawn.
    this.rebuildPetsFromLayout(this.layout);
  }

  /** Rebuild all derived state from a new layout. Reassigns existing characters.
   *  @param shift Optional pixel shift to apply when grid expands left/up */
  rebuildFromLayout(layout: OfficeLayout, shift?: { col: number; row: number }): void {
    const before = this.layout;
    this.layout = layout;
    this.tileMap = layoutToTileMap(layout);
    this.seats = layoutToSeats(layout.furniture);
    this.blockedTiles = getBlockedTiles(layout.furniture);
    const elevators = this.agtyElevators;
    this.agtyElevators = findElevators(layout, this.tileMap, this.blockedTiles);
    this.agtyLinks = elevatorLinks(this.agtyElevators);
    // agty (ELEVATOR): floors whose rows moved carry their characters along.
    if (!shift)
      carryAcrossFloors(before, layout, this.characters.values(), elevators, this.agtyElevators);
    this.rebuildFurnitureInstances();
    this.walkableTiles = getWalkableTiles(this.tileMap, this.blockedTiles);

    // Shift character positions when grid expands left/up
    if (shift && (shift.col !== 0 || shift.row !== 0)) {
      for (const ch of this.characters.values()) {
        ch.tileCol += shift.col;
        ch.tileRow += shift.row;
        ch.x += shift.col * TILE_SIZE;
        ch.y += shift.row * TILE_SIZE;
        // Clear path since tile coords changed
        ch.path = [];
        ch.moveProgress = 0;
      }
    }

    // Shift pet positions when grid expands left/up
    if (shift && (shift.col !== 0 || shift.row !== 0)) {
      for (const pet of this.pets) {
        pet.tileCol += shift.col;
        pet.tileRow += shift.row;
        pet.x += shift.col * TILE_SIZE;
        pet.y += shift.row * TILE_SIZE;
        pet.path = [];
        pet.moveProgress = 0;
      }
    }

    // Reassign characters to new seats, preserving existing assignments when possible
    for (const seat of this.seats.values()) {
      seat.assigned = false;
    }

    // First pass: try to keep characters at their existing seats
    const seatless = new Set<Character>();
    // agty (ELEVATOR): a seat now on another floor (its room moved) is reached by elevator;
    // the first office with floors (the page's default one before) seats everyone at once.
    const riders: Character[] = [];
    const moved = !!floorRects(before) && !!floorRects(layout);
    const ownAtLast = new Set<Character>();
    for (const ch of this.characters.values()) {
      // B7.3: one on its way out freed its seat already; it must not take it back.
      if (ch.matrixEffect === 'despawn' && !ch.agtyAway) continue;
      if (ch.agtySeatMissing && ch.agtySeatId && this.seats.has(ch.agtySeatId)) {
        // Its own seat arrived (the office drawn once the roster was back): there, at once.
        ch.agtySeatMissing = undefined;
        ch.seatId = ch.agtySeatId;
        ownAtLast.add(ch);
      }
      if (!ch.seatId || !this.seats.has(ch.seatId)) {
        const hinted = this.agtySeat(ch.agtySeatId);
        if (hinted === null) seatless.add(ch);
        else if (hinted) ch.seatId = hinted;
      }
      if (ch.seatId && this.seats.has(ch.seatId)) {
        const seat = this.seats.get(ch.seatId)!;
        if (!seat.assigned) {
          seat.assigned = true;
          // (One riding already goes on as it was.)
          if (
            !ch.agtyAway &&
            !ch.matrixEffect &&
            (ch.agtyRide || (moved && !ownAtLast.has(ch) && seatOffFloor(layout, ch, seat.seatRow)))
          ) {
            riders.push(ch);
            continue;
          }
          // agty (LOUNGE): one resting off duty keeps its desk but stays where it rests.
          if (ch.agtyRest) continue;
          // Snap character to seat position
          ch.tileCol = seat.seatCol;
          ch.tileRow = seat.seatRow;
          const cx = seat.seatCol * TILE_SIZE + TILE_SIZE / 2;
          const cy = seat.seatRow * TILE_SIZE + TILE_SIZE / 2;
          ch.x = cx;
          ch.y = cy;
          ch.dir = seat.facingDir;
          continue;
        }
      }
      ch.seatId = null; // will be reassigned below
    }

    // Second pass: assign remaining characters to free seats
    for (const ch of this.characters.values()) {
      if (ch.seatId || seatless.has(ch) || ch.agtyOwner) continue;
      if (ch.matrixEffect === 'despawn' && !ch.agtyAway) continue;
      const seatId = this.findFreeSeat(ch.directoryName);
      if (seatId) {
        this.seats.get(seatId)!.assigned = true;
        ch.seatId = seatId;
        const seat = this.seats.get(seatId)!;
        ch.tileCol = seat.seatCol;
        ch.tileRow = seat.seatRow;
        ch.x = seat.seatCol * TILE_SIZE + TILE_SIZE / 2;
        ch.y = seat.seatRow * TILE_SIZE + TILE_SIZE / 2;
        ch.dir = seat.facingDir;
      }
    }

    for (const ch of riders) {
      if (ch.agtyRide) continue;
      if (!isWalkable(ch.tileCol, ch.tileRow, this.tileMap, this.blockedTiles)) {
        const near = nearestOnFloor(layout, this.walkableTiles, ch);
        if (near) Object.assign(ch, { tileCol: near.col, tileRow: near.row });
      }
      ch.x = ch.tileCol * TILE_SIZE + TILE_SIZE / 2;
      ch.y = ch.tileRow * TILE_SIZE + TILE_SIZE / 2;
      // A visitor stays where it visits; anyone else goes to its seat (by elevator), or is
      // put there when no elevator leads to it.
      if (ch.agtyVisit) continue;
      this.sendToSeat(ch.id);
      const seat = this.seats.get(ch.seatId!)!;
      if (ch.path.length === 0)
        Object.assign(ch, {
          tileCol: seat.seatCol,
          tileRow: seat.seatRow,
          x: seat.seatCol * TILE_SIZE + TILE_SIZE / 2,
          y: seat.seatRow * TILE_SIZE + TILE_SIZE / 2,
          dir: seat.facingDir,
        });
    }

    // Relocate any characters that ended up outside bounds or on non-walkable tiles
    for (const ch of this.characters.values()) {
      if (ch.seatId) continue; // seated characters are fine
      if (
        ch.tileCol < 0 ||
        ch.tileCol >= layout.cols ||
        ch.tileRow < 0 ||
        ch.tileRow >= layout.rows
      ) {
        this.relocateCharacterToWalkable(ch);
      } else if (!isWalkable(ch.tileCol, ch.tileRow, this.tileMap, this.blockedTiles)) {
        // agty (ELEVATOR): on a tile the new office walled in: the nearest floor on its floor.
        const near = nearestOnFloor(layout, this.walkableTiles, ch);
        if (near) {
          Object.assign(ch, {
            tileCol: near.col,
            tileRow: near.row,
            x: near.col * TILE_SIZE + TILE_SIZE / 2,
            y: near.row * TILE_SIZE + TILE_SIZE / 2,
            path: [],
            moveProgress: 0,
          });
        } else this.relocateCharacterToWalkable(ch);
      }
    }

    // Relocate any pets that ended up outside bounds or on non-walkable tiles
    for (const pet of this.pets) {
      if (
        pet.tileCol < 0 ||
        pet.tileCol >= layout.cols ||
        pet.tileRow < 0 ||
        pet.tileRow >= layout.rows ||
        !isWalkable(pet.tileCol, pet.tileRow, this.tileMap, this.blockedTiles)
      ) {
        if (this.walkableTiles.length > 0) {
          const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
          pet.tileCol = spawn.col;
          pet.tileRow = spawn.row;
          pet.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
          pet.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
          pet.path = [];
          pet.moveProgress = 0;
          pet.state = PetState.IDLE;
          pet.frame = 0;
          pet.frameTimer = 0;
          pet.followTargetId = null;
        }
      }
    }

    // Reconcile pets against the layout roster (handles editor add/remove)
    this.rebuildPetsFromLayout(layout);
  }

  /** Move a character to a random walkable tile */
  private relocateCharacterToWalkable(ch: Character): void {
    if (this.walkableTiles.length === 0) return;
    const spawn = this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)];
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.path = [];
    ch.moveProgress = 0;
  }

  getLayout(): OfficeLayout {
    return this.layout;
  }

  /** Get the blocked-tile key for a character's own seat, or null */
  private ownSeatKey(ch: Character): string | null {
    if (!ch.seatId) return null;
    const seat = this.seats.get(ch.seatId);
    if (!seat) return null;
    return `${seat.seatCol},${seat.seatRow}`;
  }

  /** Temporarily unblock a character's own seat, run fn, then re-block */
  private withOwnSeatUnblocked<T>(ch: Character, fn: () => T): T {
    const key = this.ownSeatKey(ch);
    if (key) this.blockedTiles.delete(key);
    const result = fn();
    if (key) this.blockedTiles.add(key);
    return result;
  }

  /** Collect every tile occupied by electronics furniture (PCs, monitors, etc.). */
  private buildElectronicsTileSet(): Set<string> {
    const out = new Set<string>();
    for (const item of this.layout.furniture) {
      const entry = getCatalogEntry(item.type);
      if (!entry || entry.category !== 'electronics') continue;
      for (let dr = 0; dr < entry.footprintH; dr++) {
        for (let dc = 0; dc < entry.footprintW; dc++) {
          out.add(`${item.col + dc},${item.row + dr}`);
        }
      }
    }
    return out;
  }

  /** Find the area label assigned to a seat's tile, or null. Public for e2e
   *  observability (getAgentSeats hook reads a seated agent's area). */
  seatZone(uid: string): string | null {
    const seat = this.seats.get(uid);
    if (!seat) return null;
    const tiles = this.layout.areaTiles;
    if (!tiles || tiles.length === 0) return null;
    const idx = seat.seatRow * this.layout.cols + seat.seatCol;
    if (idx < 0 || idx >= tiles.length) return null;
    return tiles[idx] ?? null;
  }

  /**
   * Does this seat face an electronics tile (PC, monitor)? Mirrors the
   * forward-and-flanking scan used by furniture auto-state.
   */
  private isSeatFacingElectronics(seat: Seat, electronicsTiles: Set<string>): boolean {
    const { dCol, dRow } = seatFacingOffset(seat.facingDir);
    for (let d = 1; d <= AUTO_ON_FACING_DEPTH; d++) {
      const tileCol = seat.seatCol + dCol * d;
      const tileRow = seat.seatRow + dRow * d;
      if (electronicsTiles.has(`${tileCol},${tileRow}`)) return true;
      if (dCol !== 0) {
        if (
          electronicsTiles.has(`${tileCol},${tileRow - 1}`) ||
          electronicsTiles.has(`${tileCol},${tileRow + 1}`)
        ) {
          return true;
        }
      } else if (
        electronicsTiles.has(`${tileCol - 1},${tileRow}`) ||
        electronicsTiles.has(`${tileCol + 1},${tileRow}`)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Random-pick a seat from a candidate list, biased toward seats that face an
   * electronics tile. Returns null when the candidate list is empty.
   */
  private pickFromSeats(seatUids: string[], electronicsTiles: Set<string>): string | null {
    if (seatUids.length === 0) return null;
    const pcSeats: string[] = [];
    const otherSeats: string[] = [];
    for (const uid of seatUids) {
      const seat = this.seats.get(uid);
      if (!seat) continue;
      if (this.isSeatFacingElectronics(seat, electronicsTiles)) {
        pcSeats.push(uid);
      } else {
        otherSeats.push(uid);
      }
    }
    if (pcSeats.length > 0) return pcSeats[Math.floor(Math.random() * pcSeats.length)];
    if (otherSeats.length > 0) return otherSeats[Math.floor(Math.random() * otherSeats.length)];
    return null;
  }

  /**
   * 3-stage seat picker for top-level agents.
   *
   *   Stage 1: If `directoryName` is given and `areaMappings[directoryName]` lists
   *            Area labels, prefer free seats whose tile is labeled with one
   *            of those areas.
   *   Stage 2: Prefer free seats whose tile has NO area label (unzoned).
   *   Stage 3: Any free seat.
   *
   * Each stage routes through `pickFromSeats` for the PC-bias rule. Returns
   * null only when every seat is already occupied. Passing `undefined`
   * preserves pre-Areas single-stage behavior (skips Stage 1; Stage 2 picks
   * unzoned seats from a layout without `areaTiles`, which is every seat).
   */
  /** agty (T-0066): for a seat whose chair the user removed, the chair the server
   *  names (`agtySeats`; null: none, the character works in place); a seat that is there is
   *  itself; undefined: no word. */
  private agtySeat(seatId: string | null | undefined): string | null | undefined {
    if (!seatId || this.seats.has(seatId)) return seatId ?? undefined;
    const hints = (this.layout as { agtySeats?: Record<string, string | null> }).agtySeats;
    return hints && Object.hasOwn(hints, seatId) ? hints[seatId] : undefined;
  }

  private findFreeSeat(directoryName?: string): string | null {
    const electronicsTiles = this.buildElectronicsTileSet();
    const freeSeats: string[] = [];
    for (const [uid, seat] of this.seats) {
      if (!seat.assigned) freeSeats.push(uid);
    }
    if (freeSeats.length === 0) return null;

    const areaLabels = directoryName ? this.areaMappings[directoryName] : undefined;

    // Stage 1 — in-area seats for the Directory's mapped Area labels.
    if (areaLabels && areaLabels.length > 0) {
      const wanted = new Set(areaLabels);
      const inArea = freeSeats.filter((uid) => {
        const label = this.seatZone(uid);
        return label !== null && wanted.has(label);
      });
      const pick = this.pickFromSeats(inArea, electronicsTiles);
      if (pick) return pick;
    }

    // Stage 2 — unzoned seats (no area label, or layout has no areas at all).
    const unzoned = freeSeats.filter((uid) => this.seatZone(uid) === null);
    const pick2 = this.pickFromSeats(unzoned, electronicsTiles);
    if (pick2) return pick2;

    // Stage 3 — any free seat.
    return this.pickFromSeats(freeSeats, electronicsTiles);
  }

  /** Closest walkable tile to (col,row) not occupied by another character, or null. */
  private closestFreeWalkableTile(col: number, row: number): { col: number; row: number } | null {
    const occupied = new Set<string>();
    for (const ch of this.characters.values()) {
      occupied.add(`${ch.tileCol},${ch.tileRow}`);
    }
    let best: { col: number; row: number } | null = null;
    let bestDist = Infinity;
    for (const tile of this.walkableTiles) {
      if (occupied.has(`${tile.col},${tile.row}`)) continue;
      const d = Math.abs(tile.col - col) + Math.abs(tile.row - row);
      if (d < bestDist) {
        best = tile;
        bestDist = d;
      }
    }
    return best;
  }

  /**
   * Pick a diverse palette for a new agent based on currently active agents.
   * First 6 agents each get a unique skin (random order). Beyond 6, skins
   * repeat in balanced rounds with a random hue shift (≥45°).
   */
  private pickDiversePalette(): { palette: number; hueShift: number } {
    // Count how many non-sub-agents use each base palette (0-5)
    const paletteCount = getLoadedCharacterCount();
    const counts = new Array(paletteCount).fill(0) as number[];
    for (const ch of this.characters.values()) {
      if (ch.isSubagent) continue;
      if (ch.palette < paletteCount) counts[ch.palette]++;
    }
    return pickDiversePalette(paletteCount, counts);
  }

  addAgent(
    id: number,
    preferredPalette?: number,
    preferredHueShift?: number,
    preferredSeatId?: string,
    skipSpawnEffect?: boolean,
    directoryName?: string,
    nearAgentId?: number,
  ): void {
    if (this.characters.has(id)) return;

    let palette: number;
    let hueShift: number;
    if (preferredPalette !== undefined) {
      palette = preferredPalette;
      hueShift = preferredHueShift ?? 0;
    } else {
      const pick = this.pickDiversePalette();
      palette = pick.palette;
      hueShift = pick.hueShift;
    }

    // Try preferred seat first, then (for teammates) the seat closest to the
    // anchor agent, then any free seat. anchorTile resolves to the anchor's SEAT
    // (stable from creation) rather than its live tile, so a teammate placed while
    // the lead is still walking to its seat still clusters around the final seat.
    const anchor = nearAgentId !== undefined ? this.characters.get(nearAgentId) : undefined;
    const anchorAt = anchorTile(anchor, this.seats);
    let seatId: string | null = null;
    const serverSeat = preferredSeatId;
    const hinted = this.agtySeat(preferredSeatId);
    if (hinted !== undefined) preferredSeatId = hinted ?? undefined;
    if (preferredSeatId && this.seats.has(preferredSeatId)) {
      const seat = this.seats.get(preferredSeatId)!;
      if (!seat.assigned) {
        seatId = preferredSeatId;
      }
    }
    if (!seatId && anchorAt) {
      seatId = closestFreeSeat(this.seats, anchorAt.col, anchorAt.row);
    }
    if (!seatId && hinted !== null) {
      seatId = this.findFreeSeat(directoryName);
    }

    let ch: Character;
    if (seatId) {
      const seat = this.seats.get(seatId)!;
      seat.assigned = true;
      ch = createCharacter(id, palette, seatId, seat, hueShift);
    } else {
      // No seats — teammates spawn beside their anchor, others at a random walkable tile
      let spawn = anchorAt ? this.closestFreeWalkableTile(anchorAt.col, anchorAt.row) : null;
      if (!spawn) {
        spawn =
          this.walkableTiles.length > 0
            ? this.walkableTiles[Math.floor(Math.random() * this.walkableTiles.length)]
            : { col: 1, row: 1 };
      }
      ch = createCharacter(id, palette, null, null, hueShift);
      ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
      ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
      ch.tileCol = spawn.col;
      ch.tileRow = spawn.row;
    }

    if (directoryName) {
      ch.directoryName = directoryName;
    }
    if (serverSeat) ch.agtySeatId = serverSeat;
    if (serverSeat && hinted === undefined && !this.seats.has(serverSeat))
      ch.agtySeatMissing = true;
    if (!skipSpawnEffect) {
      startMatrixEffect(ch, 'spawn');
    }
    this.characters.set(id, ch);
  }

  // ── Greeter ───────────────────────────────────────────────────
  // The Intro is diegetic: a char_0 character stands near the office's
  // bottom-left corner and "speaks" the tour through a DOM bubble
  // (IntroBubble). It is not an agent — see the `greeter` field.

  /** Spawn the greeter near the office's bottom-left corner: target tile
   *  GREETER_TILE_MARGIN in from the left and bottom edges, falling
   *  back to the closest walkable tile when the target is a seat, furniture,
   *  a wall, or VOID (seat tiles are in blockedTiles, so closestFreeWalkableTile
   *  covers every one of those). Idempotent; a remount mid-despawn (StrictMode)
   *  revives it. */
  spawnGreeter(): void {
    this.greeterCameraCancelled = false;
    if (this.greeter) {
      if (this.greeter.matrixEffect === 'despawn') startMatrixEffect(this.greeter, 'spawn');
      return;
    }
    const spawn = this.closestFreeWalkableTile(
      GREETER_TILE_MARGIN,
      this.layout.rows - 1 - GREETER_TILE_MARGIN,
    );
    if (!spawn) return; // no walkable tile — IntroBubble falls back to a fixed panel
    const ch = createCharacter(GREETER_ID, 0, null, null, 0);
    ch.isGreeter = true;
    ch.state = CharacterState.IDLE;
    ch.isActive = false;
    ch.dir = Direction.DOWN;
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    startMatrixEffect(ch, 'spawn');
    this.greeter = ch;
  }

  /** Start the greeter's despawn effect and release the greeter camera. The
   *  character is dropped once the effect finishes (see update()).
   *  Idempotent — every close path (answer, Escape, hooksStatus) funnels here. */
  despawnGreeter(): void {
    this.greeterCameraTarget = null;
    this.greeterCameraCancelled = false;
    if (!this.greeter || this.greeter.matrixEffect === 'despawn') return;
    startMatrixEffect(this.greeter, 'despawn');
  }

  /** OWNER-AVATAR: the owner's own character, in front of a lobby board a layout still has, else
   *  just inside the office door (the middle of floor 1's last rows: the lobby board stands
   *  outside since building-a-1104). It is in `characters` so it walks, rides and draws as
   *  everyone does; the agent-only loops skip it by `agtyOwner`. Idempotent; null when no tile
   *  is free. */
  spawnOwner(palette = 0, hueShift = 0): Character | null {
    const had = this.characters.get(OWNER_CHARACTER_ID);
    if (had) return had;
    const board = this.layout.furniture.find((f) => f.type === BOARD_TYPE);
    const floors = (this.layout as { agtyFloors?: Array<{ row: number; rows: number }> })
      .agtyFloors;
    const first = floors?.[0] ?? { row: 0, rows: this.layout.rows };
    const spawn = board
      ? this.closestFreeWalkableTile(
          board.col + OWNER_SPAWN_FROM_BOARD.col,
          board.row + OWNER_SPAWN_FROM_BOARD.row,
        )
      : this.closestFreeWalkableTile(
          this.layout.cols >> 1,
          first.row + first.rows - OWNER_SPAWN_FROM_DOOR_ROWS,
        );
    if (!spawn) return null;
    const ch = createCharacter(OWNER_CHARACTER_ID, palette, null, null, hueShift);
    Object.assign(ch, {
      agtyOwner: true,
      isActive: false,
      state: CharacterState.IDLE,
      dir: Direction.DOWN,
      tileCol: spawn.col,
      tileRow: spawn.row,
      x: spawn.col * TILE_SIZE + TILE_SIZE / 2,
      y: spawn.row * TILE_SIZE + TILE_SIZE / 2,
    });
    startMatrixEffect(ch, 'spawn');
    this.characters.set(ch.id, ch);
    return ch;
  }

  /** Per-frame update from the bubble overlay; ignored once the user panned. */
  setGreeterCameraTarget(p: { x: number; y: number }): void {
    if (!this.greeterCameraCancelled) this.greeterCameraTarget = p;
  }

  /** Manual pan during the ask: stop re-centering until the next spawn. */
  cancelGreeterCamera(): void {
    this.greeterCameraTarget = null;
    this.greeterCameraCancelled = true;
  }

  /** Every manual pan (mouse, wheel, touch) takes the camera back from both
   *  automatic drivers: character follow and the greeter's ask. */
  breakCameraFollow(): void {
    this.cameraFollowId = null;
    this.cancelGreeterCamera();
  }

  /** Select an agent's character and have the camera follow it — what a card
   *  tap does to the office. No-op for an agent with no character. */
  /** False when nothing happened: no such character, or it is out of sight (held while the page settles, or home). */
  selectAndFollow(id: number): boolean {
    const ch = this.characters.get(id);
    if (!ch || ch.agtyAway) return false;
    // T-106: a row asked for inside an open phone sheet (the team list, the "+N" lists) keeps the sheet,
    // for the new character, in the same notification; with no sheet open none opens. (A canvas tap
    // assigns selectedAgentId directly: it selects only.)
    if (this._infoAgentId !== null && !ch.agtyOwner) this._infoAgentId = id;
    this.selectedAgentId = id;
    this.cameraFollowId = id;
    return true;
  }

  /** The agent that owns `id`'s terminal: a sub-agent's parent, else itself. */
  terminalOwnerOf(id: number): number {
    return this.subagentMeta.get(id)?.parentAgentId ?? id;
  }

  removeAgent(id: number): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    if (ch.matrixEffect === 'despawn') return; // already despawning
    ch.agtyAway = false; // agty (T-0041): removed means gone, home or not
    // Free seat and clear selection immediately
    if (ch.seatId) {
      const seat = this.seats.get(ch.seatId);
      if (seat) seat.assigned = false;
    }
    if (this.selectedAgentId === id) this.selectedAgentId = null;
    if (this.cameraFollowId === id) this.cameraFollowId = null;
    // Start despawn animation instead of immediate delete
    startMatrixEffect(ch, 'despawn');
    ch.bubbleType = null;
  }

  /** Find seat uid at a given tile position, or null */
  getSeatAtTile(col: number, row: number): string | null {
    for (const [uid, seat] of this.seats) {
      if (seat.seatCol === col && seat.seatRow === row) return uid;
    }
    return null;
  }

  /** Reassign an agent from their current seat to a new seat */
  reassignSeat(agentId: number, seatId: string): void {
    const ch = this.characters.get(agentId);
    if (!ch || ch.agtyOwner) return; // OWNER-AVATAR: the owner's character takes no desk
    // Unassign old seat
    if (ch.seatId) {
      const old = this.seats.get(ch.seatId);
      if (old) old.assigned = false;
    }
    // Assign new seat
    const seat = this.seats.get(seatId);
    if (!seat || seat.assigned) return;
    seat.assigned = true;
    ch.seatId = seatId;
    // Pathfind to new seat (unblock own seat tile for this query)
    const path = this.withOwnSeatUnblocked(ch, () =>
      findPath(
        ch.tileCol,
        ch.tileRow,
        seat.seatCol,
        seat.seatRow,
        this.tileMap,
        this.blockedTiles,
        this.agtyLinks,
      ),
    );
    if (path.length > 0) {
      ch.path = path;
      ch.moveProgress = 0;
      ch.state = CharacterState.WALK;
      ch.frame = 0;
      ch.frameTimer = 0;
    } else {
      // Already at seat or no path — sit down
      ch.state = CharacterState.TYPE;
      ch.dir = seat.facingDir;
      ch.frame = 0;
      ch.frameTimer = 0;
      if (!ch.isActive) {
        ch.seatTimer = INACTIVE_SEAT_TIMER_MIN_SEC + Math.random() * INACTIVE_SEAT_TIMER_RANGE_SEC;
      }
    }
  }

  /**
   * Move a just-linked teammate to the free seat closest to its lead, so teams
   * cluster. Only moves when that seat is strictly closer than the teammate's
   * current one — a teammate created as a plain external agent (seated by an
   * arbitrary findFreeSeat) and tagged as a teammate only after tag discovery
   * would otherwise keep its arbitrary seat, unlike an inline teammate seated
   * next to the lead at creation.
   */
  private reseatNextToLead(teammateId: number, leadId: number): void {
    const teammate = this.characters.get(teammateId);
    const lead = this.characters.get(leadId);
    if (!teammate || !lead) return;
    const anchorAt = anchorTile(lead, this.seats);
    if (!anchorAt) return;
    const target = closestFreeSeat(this.seats, anchorAt.col, anchorAt.row);
    if (!target || target === teammate.seatId) return;
    const targetSeat = this.seats.get(target)!;
    const targetDist =
      Math.abs(targetSeat.seatCol - anchorAt.col) + Math.abs(targetSeat.seatRow - anchorAt.row);
    const currentSeat = teammate.seatId ? this.seats.get(teammate.seatId) : undefined;
    const currentDist = currentSeat
      ? Math.abs(currentSeat.seatCol - anchorAt.col) + Math.abs(currentSeat.seatRow - anchorAt.row)
      : Infinity;
    if (targetDist < currentDist) {
      this.reassignSeat(teammateId, target);
    }
  }

  /** Send an agent back to their currently assigned seat */
  sendToSeat(agentId: number): void {
    const ch = this.characters.get(agentId);
    if (!ch || !ch.seatId) return;
    const seat = this.seats.get(ch.seatId);
    if (!seat) return;
    const path = this.withOwnSeatUnblocked(ch, () =>
      findPath(
        ch.tileCol,
        ch.tileRow,
        seat.seatCol,
        seat.seatRow,
        this.tileMap,
        this.blockedTiles,
        this.agtyLinks,
      ),
    );
    if (path.length > 0) {
      ch.path = path;
      ch.moveProgress = 0;
      ch.state = CharacterState.WALK;
      ch.frame = 0;
      ch.frameTimer = 0;
    } else {
      // Already at seat — sit down
      ch.state = CharacterState.TYPE;
      ch.dir = seat.facingDir;
      ch.frame = 0;
      ch.frameTimer = 0;
      if (!ch.isActive) {
        ch.seatTimer = INACTIVE_SEAT_TIMER_MIN_SEC + Math.random() * INACTIVE_SEAT_TIMER_RANGE_SEC;
      }
    }
  }

  /** Walk an agent to an arbitrary walkable tile (right-click command) */
  walkToTile(agentId: number, col: number, row: number): boolean {
    const ch = this.characters.get(agentId);
    if (!ch || ch.isSubagent) return false;
    if (!isWalkable(col, row, this.tileMap, this.blockedTiles)) {
      // Also allow walking to own seat tile (blocked for others but not self)
      const key = this.ownSeatKey(ch);
      if (!key || key !== `${col},${row}`) return false;
    }
    const path = this.withOwnSeatUnblocked(ch, () =>
      findPath(ch.tileCol, ch.tileRow, col, row, this.tileMap, this.blockedTiles, this.agtyLinks),
    );
    if (path.length === 0) return false;
    ch.path = path;
    ch.moveProgress = 0;
    ch.state = CharacterState.WALK;
    ch.frame = 0;
    ch.frameTimer = 0;
    return true;
  }

  /**
   * Queue one direct keyboard step for the selected idle agent. Held-key
   * continuation is added only after a tile boundary, never by OS repeats.
   */
  walkSelectedStep(
    action: CameraKey,
    queue = true,
    /** OWNER-AVATAR: who walks (walk.ts walkRoute: the selected one, else the owner's character). */
    id: number | null = this.selectedAgentId,
  ): 'walked' | 'blocked' | 'active' | 'unavailable' {
    const ch = id === null ? undefined : this.characters.get(id);
    if (!ch) return 'unavailable';
    const decision = walkDecision(ch);
    if (decision !== 'walked') return decision;
    if (!queue) return 'walked';
    // T-203: a key takes over a walk it did not start (a wander, the way back to the desk, a
    // right-click walk): the tile being entered stays, the rest of that way is dropped. Else the
    // step queued behind it, or not at all past WALK_QUEUE_MAX, and the keys looked dead.
    if (!ch.keyboardWalk && ch.path.length > 1) ch.path.length = 1;
    if (!canQueueWalkStep(ch.path)) return 'walked';
    const seat = ch.seatId ? this.seats.get(ch.seatId) : undefined;
    // 8 directions: the held keys together (W+D a diagonal); a press with none held, its own.
    const held = this.heldWalkKeys.includes(action) ? this.heldWalkKeys : [action];
    const step = walkStepOf(held, this.heldWalkIso);
    if (!step) return 'unavailable';
    const target = walkStepTarget(step, {
      tileCol: ch.tileCol,
      tileRow: ch.tileRow,
      path: ch.path,
      tileMap: this.tileMap,
      blockedTiles: this.blockedTiles,
      ownSeat: seat ? { col: seat.seatCol, row: seat.seatRow } : null,
      layout: this.layout,
    });
    if (!target) return 'blocked';
    ch.path.push(target);
    ch.keyboardWalk = true;
    this.keyboardWalkAgentId = ch.id;
    if (ch.state !== CharacterState.WALK) {
      ch.state = CharacterState.WALK;
      ch.moveProgress = 0;
      ch.frame = 0;
      ch.frameTimer = 0;
    }
    this.cameraFollowId = ch.id; // the camera goes where it goes
    return 'walked';
  }

  /** Update the current physical keys; their winner is chosen at tile boundaries. */
  setHeldWalkKeys(keys: HeldWalkKeys, iso = this.heldWalkIso): void {
    this.heldWalkKeys = [...keys];
    this.heldWalkIso = iso;
    const ch =
      this.keyboardWalkAgentId === null ? undefined : this.characters.get(this.keyboardWalkAgentId);
    if (ch?.heldWalkQueued) {
      ch.path.pop();
      ch.heldWalkQueued = undefined;
      this.prepareHeldWalk(ch);
    }
  }

  /** Queue the held-key winner behind the tile currently being entered. */
  private prepareHeldWalk(ch: Character): void {
    if (
      !ch.keyboardWalk ||
      this.keyboardWalkAgentId !== ch.id ||
      ch.isActive ||
      ch.state !== CharacterState.WALK ||
      ch.path.length !== 1
    )
      return;
    const seat = ch.seatId ? this.seats.get(ch.seatId) : undefined;
    const target = heldKeyboardWalkTarget(
      this.heldWalkKeys,
      {
        tileCol: ch.tileCol,
        tileRow: ch.tileRow,
        path: ch.path,
        tileMap: this.tileMap,
        blockedTiles: this.blockedTiles,
        ownSeat: seat ? { col: seat.seatCol, row: seat.seatRow } : null,
        layout: this.layout,
      },
      this.heldWalkIso,
    );
    if (target) {
      ch.path.push(target);
      ch.heldWalkQueued = true;
    }
  }

  /** Create a sub-agent character with the parent's palette. Returns the sub-agent ID. */
  addSubagent(parentAgentId: number, parentToolId: string): number {
    const key = `${parentAgentId}:${parentToolId}`;
    if (this.subagentIdMap.has(key)) return this.subagentIdMap.get(key)!;

    const id = this.nextSubagentId--;
    const parentCh = this.characters.get(parentAgentId);
    const palette = parentCh ? parentCh.palette : 0;
    const hueShift = parentCh ? parentCh.hueShift : 0;

    // Find the closest walkable tile to the parent, avoiding tiles occupied by other characters
    const parentCol = parentCh ? parentCh.tileCol : 0;
    const parentRow = parentCh ? parentCh.tileRow : 0;
    let spawn = { col: parentCol, row: parentRow };
    if (this.walkableTiles.length > 0) {
      spawn = this.closestFreeWalkableTile(parentCol, parentRow) ?? this.walkableTiles[0];
    }

    const ch = createCharacter(id, palette, null, null, hueShift);
    ch.x = spawn.col * TILE_SIZE + TILE_SIZE / 2;
    ch.y = spawn.row * TILE_SIZE + TILE_SIZE / 2;
    ch.tileCol = spawn.col;
    ch.tileRow = spawn.row;
    // Face the same direction as the parent agent
    if (parentCh) ch.dir = parentCh.dir;
    ch.isSubagent = true;
    ch.parentAgentId = parentAgentId;
    startMatrixEffect(ch, 'spawn');
    this.characters.set(id, ch);

    this.subagentIdMap.set(key, id);
    this.subagentMeta.set(id, { parentAgentId, parentToolId });
    return id;
  }

  /** Remove a specific sub-agent character and free its seat */
  removeSubagent(parentAgentId: number, parentToolId: string): void {
    const key = `${parentAgentId}:${parentToolId}`;
    const id = this.subagentIdMap.get(key);
    if (id === undefined) return;

    const ch = this.characters.get(id);
    if (ch) {
      if (ch.matrixEffect === 'despawn') {
        // Already despawning — just clean up maps
        this.subagentIdMap.delete(key);
        this.subagentMeta.delete(id);
        return;
      }
      if (ch.seatId) {
        const seat = this.seats.get(ch.seatId);
        if (seat) seat.assigned = false;
      }
      // Start despawn animation — keep character in map for rendering
      startMatrixEffect(ch, 'despawn');
      ch.bubbleType = null;
    }
    // Clean up tracking maps immediately so keys don't collide
    this.subagentIdMap.delete(key);
    this.subagentMeta.delete(id);
    if (this.selectedAgentId === id) this.selectedAgentId = null;
    if (this.cameraFollowId === id) this.cameraFollowId = null;
  }

  /** Remove all sub-agents belonging to a parent agent */
  removeAllSubagents(parentAgentId: number): void {
    const toRemove: string[] = [];
    for (const [key, id] of this.subagentIdMap) {
      const meta = this.subagentMeta.get(id);
      if (meta && meta.parentAgentId === parentAgentId) {
        const ch = this.characters.get(id);
        if (ch) {
          if (ch.matrixEffect === 'despawn') {
            // Already despawning — just clean up maps
            this.subagentMeta.delete(id);
            toRemove.push(key);
            continue;
          }
          if (ch.seatId) {
            const seat = this.seats.get(ch.seatId);
            if (seat) seat.assigned = false;
          }
          // Start despawn animation
          startMatrixEffect(ch, 'despawn');
          ch.bubbleType = null;
        }
        this.subagentMeta.delete(id);
        if (this.selectedAgentId === id) this.selectedAgentId = null;
        if (this.cameraFollowId === id) this.cameraFollowId = null;
        toRemove.push(key);
      }
    }
    for (const key of toRemove) {
      this.subagentIdMap.delete(key);
    }
  }

  /** Look up the sub-agent character ID for a given parent+toolId, or null */
  getSubagentId(parentAgentId: number, parentToolId: string): number | null {
    return this.subagentIdMap.get(`${parentAgentId}:${parentToolId}`) ?? null;
  }

  setAgentActive(id: number, active: boolean): void {
    const ch = this.characters.get(id);
    if (ch) {
      const wasActive = ch.isActive;
      ch.isActive = active;
      // agty (C1): on a coffee break the character finishes it; the director brings it back.
      if (ch.agtyRest?.brk) return this.rebuildFurnitureInstances();
      if (shouldReturnToSeat(wasActive, active)) {
        ch.keyboardWalk = undefined;
        ch.heldWalkQueued = undefined;
        this.sendToSeat(id);
      }
      if (!active) {
        // Sentinel -1: signals turn just ended, skip next seat rest timer.
        // Prevents the WALK handler from setting a 2-4 min rest on arrival.
        ch.seatTimer = -1;
        ch.path = [];
        ch.moveProgress = 0;
      }
      this.rebuildFurnitureInstances();
    }
  }

  /** Rebuild furniture instances with auto-state applied (active agents turn electronics ON) */
  private rebuildFurnitureInstances(): void {
    // Collect tiles where active agents face desks
    const autoOnTiles = new Set<string>();
    for (const ch of this.characters.values()) {
      if (!ch.isActive || !ch.seatId) continue;
      const seat = this.seats.get(ch.seatId);
      if (!seat) continue;
      // Find the desk tile(s) the agent faces from their seat
      const dCol =
        seat.facingDir === Direction.RIGHT ? 1 : seat.facingDir === Direction.LEFT ? -1 : 0;
      const dRow = seat.facingDir === Direction.DOWN ? 1 : seat.facingDir === Direction.UP ? -1 : 0;
      // Check tiles in the facing direction (desk could be 1-3 tiles deep)
      for (let d = 1; d <= AUTO_ON_FACING_DEPTH; d++) {
        const tileCol = seat.seatCol + dCol * d;
        const tileRow = seat.seatRow + dRow * d;
        autoOnTiles.add(`${tileCol},${tileRow}`);
      }
      // Also check tiles to the sides of the facing direction (desks can be wide)
      for (let d = 1; d <= AUTO_ON_SIDE_DEPTH; d++) {
        const baseCol = seat.seatCol + dCol * d;
        const baseRow = seat.seatRow + dRow * d;
        if (dCol !== 0) {
          // Facing left/right: check tiles above and below
          autoOnTiles.add(`${baseCol},${baseRow - 1}`);
          autoOnTiles.add(`${baseCol},${baseRow + 1}`);
        } else {
          // Facing up/down: check tiles left and right
          autoOnTiles.add(`${baseCol - 1},${baseRow}`);
          autoOnTiles.add(`${baseCol + 1},${baseRow}`);
        }
      }
    }

    // agty (ELEVATOR): the elevators are drawn with the furniture.
    const elevators = this.agtyElevators?.map((e) => e.instance) ?? [];
    // agty (LOUNGE): a machine in use shows its state.
    const pantry = (items: PlacedFurniture[]) =>
      this.agtyPantry.size
        ? items.map((i) =>
            this.agtyPantry.has(i.uid) ? { ...i, type: this.agtyPantry.get(i.uid)! } : i,
          )
        : items;
    if (autoOnTiles.size === 0) {
      this.furniture = [...layoutToFurnitureInstances(pantry(this.layout.furniture)), ...elevators];
      return;
    }

    // Build modified furniture list with auto-state and animation applied
    const animFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    const modifiedFurniture: PlacedFurniture[] = this.layout.furniture.map((item) => {
      const entry = getCatalogEntry(item.type);
      if (!entry) return item;
      // Check if any tile of this furniture overlaps an auto-on tile
      for (let dr = 0; dr < entry.footprintH; dr++) {
        for (let dc = 0; dc < entry.footprintW; dc++) {
          if (autoOnTiles.has(`${item.col + dc},${item.row + dr}`)) {
            let onType = getOnStateType(item.type);
            if (onType !== item.type) {
              // Check if the on-state type has animation frames
              const frames = getAnimationFrames(onType);
              if (frames && frames.length > 1) {
                const frameIdx = animFrame % frames.length;
                onType = frames[frameIdx];
              }
              return { ...item, type: onType };
            }
            return item;
          }
        }
      }
      return item;
    });

    this.furniture = [...layoutToFurnitureInstances(pantry(modifiedFurniture)), ...elevators];
  }

  /** agty (LOUNGE): show a machine in one of its states (a catalog type), or idle again (null). */
  setPantryType(uid: string, type: string | null): void {
    if (this.agtyPantry.get(uid) === (type ?? undefined)) return;
    if (type === null) this.agtyPantry.delete(uid);
    else this.agtyPantry.set(uid, type);
    this.rebuildFurnitureInstances();
  }

  setAgentTool(id: number, tool: string | null): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.currentTool = tool;
    }
  }

  showPermissionBubble(id: number): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.bubbleType = 'permission';
      ch.bubbleTimer = 0;
    }
  }

  clearPermissionBubble(id: number): void {
    const ch = this.characters.get(id);
    if (ch && ch.bubbleType === 'permission') {
      ch.bubbleType = null;
      ch.bubbleTimer = 0;
    }
  }

  showWaitingBubble(id: number, awaitingInput = false): void {
    const ch = this.characters.get(id);
    if (ch) {
      ch.bubbleType = 'waiting';
      ch.waitingAwaitingInput = awaitingInput;
      ch.bubbleTimer = WAITING_BUBBLE_DURATION_SEC;
    }
  }

  /** Dismiss bubble on click — permission: instant, waiting: quick fade */
  dismissBubble(id: number): void {
    const ch = this.characters.get(id);
    if (!ch || !ch.bubbleType) return;
    if (ch.bubbleType === 'permission') {
      ch.bubbleType = null;
      ch.bubbleTimer = 0;
    } else if (ch.bubbleType === 'waiting') {
      // Trigger immediate fade (0.3s remaining)
      ch.bubbleTimer = Math.min(ch.bubbleTimer, DISMISS_BUBBLE_FAST_FADE_SEC);
    }
  }

  // ── Pets ──────────────────────────────────────────────────────

  /**
   * Add a pet to the live runtime. Spawns on `placedPet`'s tile, or a random walkable tile without one.
   * Mirror in `this.layout.pets` so debounced saveLayout serialises the roster.
   * Drops a pet whose species is not a mascot (stale or hand-edited layouts).
   */
  addPet(placedPet: PlacedPet): void {
    // Defensive guards (upstream 5e6c0a0)
    if (
      typeof placedPet.id !== 'string' ||
      placedPet.id.length === 0 ||
      placedPet.id.length > MAX_PET_ID_LENGTH
    ) {
      return;
    }
    const petType = PET_SPECIES.indexOf(placedPet.species as (typeof PET_SPECIES)[number]);
    if (petType < 0) return;
    if (this.pets.some((p) => p.id === placedPet.id)) return; // de-dupe
    const spawn = pickPetSpawn(placedPet, this.walkableTiles);
    if (!spawn) return; // no spawn space — silently drop
    const pet = createPet(placedPet.id, petType, spawn.col, spawn.row);
    pet.name = getPetName(petType);
    this.pets.push(pet);
    this.syncLayoutPets();
  }

  /** Whether a pet can be dropped on (col,row): a walkable tile, the same test its wandering uses. */
  canPlacePetAt(col: number, row: number): boolean {
    return isWalkable(col, row, this.tileMap, this.blockedTiles);
  }

  /** Remove a pet by id. Idempotent. */
  removePet(id: string): void {
    const before = this.pets.length;
    this.pets = this.pets.filter((p) => p.id !== id);
    if (this.pets.length !== before) {
      this.syncLayoutPets();
    }
  }

  /** Shallow snapshot for external consumers (renderer, hooks). */
  getPets(): Pet[] {
    return this.pets.slice();
  }

  /** Unique petType values currently placed. Used by the Pets toolbar to mark active rows. */
  getActivePetTypes(): number[] {
    const seen = new Set<number>();
    for (const p of this.pets) seen.add(p.petType);
    return Array.from(seen);
  }

  /**
   * Hit-test pets at a pixel world position. Sorts back-to-front (largest y wins on tie)
   * so the visually-frontmost pet receives the click.
   * Returns the pet id or null.
   */
  getPetAt(worldX: number, worldY: number): string | null {
    const ordered = this.pets.slice().sort((a, b) => b.y - a.y);
    for (const pet of ordered) {
      const left = pet.x - PET_HIT_HALF_WIDTH;
      const right = pet.x + PET_HIT_HALF_WIDTH;
      const top = pet.y - PET_HIT_HEIGHT;
      const bottom = pet.y;
      if (worldX >= left && worldX <= right && worldY >= top && worldY <= bottom) {
        return pet.id;
      }
    }
    return null;
  }

  /** Show the heart bubble on a pet for WAITING_BUBBLE_DURATION_SEC. */
  showPetBubble(petId: string): void {
    const pet = this.pets.find((p) => p.id === petId);
    if (!pet) return;
    pet.bubbleType = 'heart';
    pet.bubbleTimer = WAITING_BUBBLE_DURATION_SEC;
  }

  /** Dismiss the heart bubble on click; collapses timer to a fast fade. */
  dismissPetBubble(petId: string): void {
    const pet = this.pets.find((p) => p.id === petId);
    if (!pet || !pet.bubbleType) return;
    pet.bubbleTimer = Math.min(pet.bubbleTimer, DISMISS_BUBBLE_FAST_FADE_SEC);
  }

  /**
   * Reconcile `this.pets` to match the layout's placed-pet roster.
   * - Pets in layout but not in runtime → spawn via addPet().
   * - Pets in runtime but not in layout → remove.
   * - Pets in both → keep existing runtime state (position, FSM).
   *
   * Called from constructor and rebuildFromLayout. Always runs AFTER walkableTiles
   * is populated.
   */
  private rebuildPetsFromLayout(layout: OfficeLayout): void {
    const placed = layout.pets ?? [];
    const placedIds = new Set(placed.map((p) => p.id));

    // 1. Remove pets no longer in layout
    this.pets = this.pets.filter((p) => placedIds.has(p.id));

    // 2. Add pets that exist in layout but not in runtime
    const existingIds = new Set(this.pets.map((p) => p.id));
    for (const p of placed) {
      if (existingIds.has(p.id)) continue;
      this.addPet(p); // pushes onto this.pets, calls syncLayoutPets()
    }
    // syncLayoutPets() inside addPet keeps this.layout.pets coherent; one final
    // sync handles the removal-only branch where addPet was never called.
    this.syncLayoutPets();
  }

  /**
   * Re-export the current pet roster into `this.layout.pets`. Called only from
   * mutating methods (addPet / removePet / rebuildPetsFromLayout) — NEVER from
   * getLayout(), which runs on every render frame.
   */
  private syncLayoutPets(): void {
    this.layout.pets = this.pets.map((p) => ({
      id: p.id,
      species: PET_SPECIES[p.petType],
      col: p.tileCol,
      row: p.tileRow,
    }));
  }

  setTeamInfo(
    id: number,
    teamName?: string,
    agentName?: string,
    isTeamLead?: boolean,
    leadAgentId?: number,
    teamUsesTmux?: boolean,
  ): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    const wasUnlinked = ch.leadAgentId === undefined;
    ch.teamName = teamName;
    ch.agentName = agentName;
    ch.isTeamLead = isTeamLead;
    ch.leadAgentId = leadAgentId;
    if (teamUsesTmux !== undefined) {
      ch.teamUsesTmux = teamUsesTmux;
    }
    // A teammate is not a headless agent: clicking it focuses its lead's terminal.
    // Adopted sessions are marked headless at creation and only later discovered
    // to be teammates, so drop the mark once the link lands.
    if (leadAgentId !== undefined) {
      ch.isHeadless = false;
    }
    // A teammate discovered only after its plain external session was adopted is
    // linked here, not at creation, so it never went through the seat-next-to-lead
    // path addAgent runs for inline teammates. Cluster it now, once, on first link.
    if (wasUnlinked && leadAgentId !== undefined && !isTeamLead) {
      this.reseatNextToLead(id, leadAgentId);
    }
  }

  /** Mark an agent as headless (adopted, no terminal to focus). */
  setHeadless(id: number, headless: boolean): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.isHeadless = headless;
  }

  setAgentContext(
    id: number,
    contextTokens: number,
    maxContextTokens: number,
    limitBasis?: ContextLimitBasis,
  ): void {
    const ch = this.characters.get(id);
    if (!ch) return;
    ch.contextTokens = contextTokens;
    ch.maxContextTokens = maxContextTokens;
    ch.contextLimitBasis = limitBasis;
  }

  update(dt: number): void {
    // Furniture animation cycling
    const prevFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    this.furnitureAnimTimer += dt;
    const newFrame = Math.floor(this.furnitureAnimTimer / FURNITURE_ANIM_INTERVAL_SEC);
    if (newFrame !== prevFrame) {
      this.rebuildFurnitureInstances();
    }

    // The greeter materializes and dematerializes like anyone else, but runs
    // no FSM — it stands where it spawned for as long as the ask is up.
    if (this.greeter && advanceMatrixEffect(this.greeter, dt) === 'despawned') {
      this.greeter = null;
    }

    const toDelete: number[] = [];
    for (const ch of this.characters.values()) {
      const effect = advanceMatrixEffect(ch, dt);
      if (effect !== 'none') {
        // agty (T-0041): one who went home is kept, out of sight.
        if (effect === 'despawned' && ch.agtyAway) ch.matrixEffect = null;
        else if (effect === 'despawned') toDelete.push(ch.id);
        continue; // skip normal FSM while the effect is (or just was) active
      }
      if (ch.agtyAway) {
        ch.agtyRide = undefined;
        continue;
      }
      // agty (ELEVATOR): a visit ends with the next work; a ride holds the character.
      if (ch.agtyVisit) visitStep(this, ch);
      if (
        (ch.agtyRide || (ch.state === CharacterState.WALK && ch.path.length > 0)) &&
        rideStep(ch, dt, this.agtyElevators)
      )
        continue;
      // agty (LOUNGE): one resting off duty is its own: still, or at a machine (a walk is the FSM's).
      if (ch.agtyRest && restStep(this, ch, dt)) continue;

      // Temporarily unblock own seat so character can pathfind to it. agty
      // T-0026: a tired character walks slower; T-0027: it wanders on its floor
      // (an idle visitor never rides home for a rest: no links).
      // OWNER-AVATAR: the owner's character goes only where it is walked.
      const wander = ch.agtyOwner ? [] : (this.wanderTiles?.(ch) ?? this.walkableTiles);
      this.withOwnSeatUnblocked(ch, () => {
        this.prepareHeldWalk(ch);
        updateCharacter(
          ch,
          dt * agtyWalkPace(ch),
          wander,
          this.seats,
          this.tileMap,
          this.blockedTiles,
          ch.agtyVisit && !ch.isActive ? null : this.agtyLinks,
        );
      });

      // Tick bubble timer for waiting bubbles
      if (ch.bubbleType === 'waiting') {
        ch.bubbleTimer -= dt;
        if (ch.bubbleTimer <= 0) {
          ch.bubbleType = null;
          ch.bubbleTimer = 0;
        }
      }
    }
    // Remove characters that finished despawn
    for (const id of toDelete) {
      // B7.4: a machine it was using goes back to its idle picture.
      const gone = this.characters.get(id);
      if (gone?.agtyRest) endRest(this, gone);
      this.characters.delete(id);
    }
    // With no rider and every door already shut, elevators add no idle-frame work.
    if (
      this.agtyDoorsMoving ||
      [...this.characters.values()].some((ch) => ch.agtyRide) ||
      this.agtyElevators?.some((e) => e.open > 0)
    ) {
      this.agtyDoorsMoving = doorsStep(this.agtyElevators, this.characters.values(), dt);
      drawElevators(this.agtyElevators);
    }

    // ── Pet FSM ────────────────────────────────────────────────
    for (const pet of this.pets) {
      updatePet(pet, dt, this.walkableTiles, this.characters, this.tileMap, this.blockedTiles);

      // Tick heart bubble timer (mirrors character waiting-bubble pattern)
      if (pet.bubbleType) {
        pet.bubbleTimer -= dt;
        if (pet.bubbleTimer <= 0) {
          pet.bubbleType = null;
          pet.bubbleTimer = 0;
        }
      }
    }
  }

  /** agty (T-0075): does anything on the office move — a walker, a spawn/despawn effect, a
   *  fading bubble, a pet on the move? false: only the slow typing/reading frames change, 10 fps
   *  shows them. PAGE-MEM: hasEffects() is the part that needs the full rate on its own. */
  isAnimating(): boolean {
    if (this.hasEffects()) return true;
    const moving = (ch: Character) =>
      !ch.agtyAway && (ch.state === CharacterState.WALK || ch.bubbleType === 'waiting');
    for (const ch of this.characters.values()) if (moving(ch)) return true;
    return this.pets.some((p) => p.state !== PetState.IDLE || p.bubbleType !== null);
  }

  /** PAGE-MEM: what needs every frame even with nobody at the office: a spawn or despawn
   *  effect, the greeter's, elevator doors on the move. */
  hasEffects(): boolean {
    if (this.greeter && this.greeter.matrixEffect !== null) return true;
    if (this.agtyDoorsMoving) return true;
    for (const ch of this.characters.values()) if (ch.matrixEffect !== null) return true;
    return false;
  }

  /** The `saveAgentSeats` payload: palette, hue and seat for every agent worth
   *  restoring. Sub-agents are excluded because they are derived state the
   *  runtime re-materializes, and the greeter never reaches here at all —
   *  it is not in `characters`. */
  getPersistableSeats(): Record<
    number,
    { palette: number; hueShift: number; seatId: string | null }
  > {
    const seats: Record<number, { palette: number; hueShift: number; seatId: string | null }> = {};
    for (const ch of this.characters.values()) {
      if (ch.isSubagent || ch.agtyOwner) continue;
      // agty (ELEVATOR): a visitor's seat is its own one, not the one it borrowed upstairs.
      // B7.2: unless somebody else holds it now (then the borrowed seat, so no seat is saved twice).
      const v = ch.agtyVisit;
      const homeTaken =
        !!v?.homeSeat &&
        [...this.characters.values()].some((c) => c !== ch && c.seatId === v.homeSeat);
      const seatId = v && !homeTaken ? v.homeSeat : ch.seatId;
      seats[ch.id] = { palette: ch.palette, hueShift: ch.hueShift, seatId };
    }
    return seats;
  }

  /** Everything the renderer draws: the agents plus, while the first-run ask
   *  is up, the consent greeter. This is the ONE place the greeter joins the
   *  agents — every other consumer reads `characters` and gets agents only. */
  getCharacters(): Character[] {
    const chars = Array.from(this.characters.values()).filter(characterDrawn);
    if (this.greeter) chars.push(this.greeter);
    return chars;
  }

  /** Get character at pixel position (for hit testing). Returns id or null.
   *  Agents only: clicks pass straight through the consent greeter, which is
   *  a prop, not something to select or follow. */
  getCharacterAt(worldX: number, worldY: number): number | null {
    const chars = Array.from(this.characters.values()).sort((a, b) => b.y - a.y);
    for (const ch of chars) {
      // Skip characters that are despawning
      if (ch.matrixEffect === 'despawn' || ch.agtyAway || ch.agtyRide?.hidden) continue;
      // Character sprite is 16x24, anchored bottom-center
      // Apply sitting offset to match visual position
      const sittingOffset = ch.state === CharacterState.TYPE ? CHARACTER_SITTING_OFFSET_PX : 0;
      const anchorY = ch.y + sittingOffset;
      // SHEET-IMPORT: a taller figure's box is as much taller, and wider in proportion
      const lift = characterLift(ch.palette, ch.hueShift);
      const half = CHARACTER_HIT_HALF_WIDTH * (1 + lift / CLASSIC_FIGURE_RISE);
      const left = ch.x - half;
      const right = ch.x + half;
      const top = anchorY - CHARACTER_HIT_HEIGHT - lift;
      const bottom = anchorY;
      if (worldX >= left && worldX <= right && worldY >= top && worldY <= bottom) {
        return ch.id;
      }
    }
    return null;
  }
}
