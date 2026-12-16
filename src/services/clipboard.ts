function copyViaExecCommand(value: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText =
    'position:fixed; left:-9999px; top:0; width:1px; height:1px; opacity:0; pointer-events:none;';
  document.body.appendChild(textarea);

  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, value.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

/**
 * Copy text reliably across HTTPS/localhost and plain HTTP LAN origins.
 * Falls back synchronously to `execCommand('copy')` when `isSecureContext` is false
 * so browser user-gesture activation is preserved.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  const canUseAsyncClipboard =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.clipboard?.writeText) &&
    (typeof window === 'undefined' || window.isSecureContext);

  if (canUseAsyncClipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyViaExecCommand(text);
    }
  }

  return copyViaExecCommand(text);
}
