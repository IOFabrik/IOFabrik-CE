/** Warnings about content that a view leaves out. They show without Developer Mode. */
export function namesOmittedContent({ code }: { code?: string }): boolean {
  return /^(HIDDEN_\w+_ONLINE_EDITS|UNREADABLE_\w+_RUNG|UNSUPPORTED_\w+_EXTERNAL_ACCESS)$/.test(code ?? '');
}
