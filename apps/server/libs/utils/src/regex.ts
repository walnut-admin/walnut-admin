export const regexMap = {
  // local 段保留前 1-2 位后打星、@domain 原样；域名不限定 TLD（旧的 (com|net|org) 会让
  // `user@example.cn` 完全不掩码，多级域名也只能从中间位置碰巧匹配）
  emailOffSensitive: /^([\w.%+-]{1,2})([\w.%+-]*)(@[\w.-]+)/,
  phoneNumberSensitive: /^(\d{3})\d{4}(\d{4})$/,
}
