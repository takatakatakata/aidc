/** スマホの画面として開いているか（Electron の橋渡しがなく、実行サービスから配った画面） */
export const isPhone = () => window.aidc?.kind === "phone";
