export function wbtoa(a: string) {
  try {
    // btoa 只吃 Latin-1 二进制字符串：先用 TextEncoder 取 UTF-8 字节再逐字节映射，
    // 取代已废弃的 unescape(encodeURIComponent(a)) 技巧（语义等价，且不依赖废弃全局）
    const bytes = new TextEncoder().encode(a)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return window.btoa(binary)
  } catch {
    return a
  }
}
export function watob(a: string) {
  try {
    const binary = window.atob(a)
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
  } catch {
    return a
  }
}
