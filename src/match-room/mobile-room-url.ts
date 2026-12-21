export function mobileRoomUrl(roomCode: string): string {
  const base = process.env.MOBILE_FRONTEND_URL?.trim() || 'https://mobile.onevonestudios.com';
  return `${base.replace(/\/+$/, '')}/match/${encodeURIComponent(roomCode)}`;
}
