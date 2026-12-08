/**
 * T-242: the phone's 알림 page, the 알림 window full-screen (mockups-1208 notice5-phone): its own head
 * (`{n}명이 기다려요` and 알림 설정 in words), the list scrolling under it, the bottom line above the dock.
 */
import { t } from '../../i18n/index.js';
import { MobilePage } from '../OfficeNavigation.js';
import { NoticeWindow } from './NoticeWindow.js';

export function NoticePhonePage({ onClose }: { onClose: () => void }) {
  return (
    <MobilePage id="notices" title={t('notice.title')} label={t('notice.mobilePage')} onClose={onClose} bare>
      <NoticeWindow phone onClose={onClose} />
    </MobilePage>
  );
}
