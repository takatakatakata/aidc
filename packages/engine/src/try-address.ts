/**
 * プレビューのサーバーの住所を、アプリを開くリンクに付ける形（Q122 (13) の (g)。技術検証 spikes/m25/f1）。
 * アプリは、開いたリンクの # の後ろの aidc= から受け取る。? の後ろに付けると、アプリの配り元（Expo）にも鍵が送られてしまう
 */
export const appAddress = (address: string) => `#aidc=${encodeURIComponent(address)}`;
