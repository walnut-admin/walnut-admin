import { describe, expect, it } from 'vitest'

import {
  digestLogIdentifier,
  maskEmail,
  maskIdentityValue,
  maskRequestSensitiveFields,
  maskSensitiveFields,
  scrubSensitiveLogText,
} from '../mask'

// libs 解耦随身份内核下沉的纯函数（原 SharedMaskService.maskIdentityValue）。
// 钉四类掩码格式 + 未知类型透传；手机号的「带/不带国家码」两条腿都要钉。

describe('maskIdentityValue', () => {
  it('phoneNumber：带国家码（+ 前缀，尾 11 位为主号）', () => {
    expect(maskIdentityValue('phoneNumber', '+8613812345678')).toBe('+86138****5678')
  })

  it('phoneNumber：不带国家码', () => {
    expect(maskIdentityValue('phoneNumber', '13812345678')).toBe('138****5678')
  })

  it('emailAddress：local 段首尾保留、中间全掩', () => {
    expect(maskIdentityValue('emailAddress', 'zhangsan@example.com')).toBe('z******n@example.com')
  })

  it('emailAddress：local 段 ≤2 时只留一个 *', () => {
    expect(maskIdentityValue('emailAddress', 'ab@example.com')).toBe('*@example.com')
  })

  it('idCard：18 位保留前 6 后 4', () => {
    expect(maskIdentityValue('idCard', '110101199001011234')).toBe('110101********1234')
  })

  it('idCard：非 18 位保留前 4 后 4', () => {
    expect(maskIdentityValue('idCard', '11010119900101')).toBe('1101****0101')
  })

  it('password：恒定 8 个 *', () => {
    expect(maskIdentityValue('password', 'whatever')).toBe('********')
  })

  it('未知类型原样透传', () => {
    expect(maskIdentityValue('nickname', 'walnut')).toBe('walnut')
  })
})

// maskEmail 的域名泛化回归。旧正则只认 `.com/.net/.org`：
// `user@example.cn` 完全不掩码（PII 泄露），其余域名靠「从中间某处开始匹配」
// 才碰巧掩盖，且会把 `@domain` 一起打星。新规则：local 段保留前 1-2 位、其余打星，`@domain` 原样。
describe('maskEmail', () => {
  it('任意 TLD（.cn）也掩码 local 段，@domain 原样', () => {
    expect(maskEmail('user@example.cn')).toBe('us**@example.cn')
  })

  it('多级域名原样保留', () => {
    expect(maskEmail('user@mail.example.org')).toBe('us**@mail.example.org')
  })

  it('单字符 local 无可掩部分，原样返回', () => {
    expect(maskEmail('a@b.com')).toBe('a@b.com')
  })

  it('两字符 local 恰好占满保留位，原样返回', () => {
    expect(maskEmail('ab@example.com')).toBe('ab@example.com')
  })

  it('local 含 + 时按字符位保留前 2 位（a+ 保留、其后打星）', () => {
    expect(maskEmail('a+b@example.com')).toBe('a+*@example.com')
  })
})

describe('digestLogIdentifier', () => {
  it('确定性、带长度、不可还原原文', () => {
    const identifier = 'alice@example.com'
    const first = digestLogIdentifier(identifier)

    expect(first).toBe(digestLogIdentifier(identifier))
    expect(first).toMatch(/^len=\d+,sha256:[0-9a-f]{12}$/)
    expect(first).not.toContain(identifier)
  })

  it('不同标识得到不同摘要', () => {
    expect(digestLogIdentifier('alice@example.com')).not.toBe(
      digestLogIdentifier('bob@example.com'),
    )
  })

  it('空串返回 len=0', () => {
    expect(digestLogIdentifier('')).toBe('len=0')
  })
})

// logger / operate-log / error reporter 共用同一份入站敏感键与整值掩码。
describe('maskRequestSensitiveFields', () => {
  it('请求面敏感键整值掩码，非敏感字段保持可读', () => {
    expect(
      maskRequestSensitiveFields({
        finish: 'rec',
        reauthToken: 'rt',
        resetToken: 'rs',
        verifyCode: '123456',
        identifier: 'alice@example.com',
        userName: 'alice',
        password: 'pw',
        // phoneCode 走精确键：不能被手机号局部掩码漏成原文
        phoneCode: '654321',
        verifier: 'v',
        remark: 'keep-me',
      }),
    ).toEqual({
      finish: '[MASKED]',
      reauthToken: '[MASKED]',
      resetToken: '[MASKED]',
      verifyCode: '[MASKED]',
      identifier: '[MASKED]',
      userName: '[MASKED]',
      password: '[MASKED]',
      phoneCode: '[MASKED]',
      verifier: '[MASKED]',
      remark: 'keep-me',
    })
  })

  it('嵌套对象与数组同样递归', () => {
    expect(
      maskRequestSensitiveFields({
        list: [{ resetToken: 'x' }, { remark: 'keep' }],
        keep: 1,
      }),
    ).toEqual({
      list: [{ resetToken: '[MASKED]' }, { remark: 'keep' }],
      keep: 1,
    })
  })

  it('credential / newPhoneCode / oldPhoneCode 及别名整值掩码（不泄漏 OTP 或 id_token）', () => {
    const masked = maskRequestSensitiveFields({
      credential: 'google-id-token-secret',
      idToken: 'jwt-id-token',
      newPhoneCode: '654321',
      oldPhoneCode: '123456',
      new_phone_code: '777777',
      old_phone_code: '888888',
      credentialToken: 'cred-token',
      keep: 'ok',
    })
    expect(masked).toEqual({
      credential: '[MASKED]',
      idToken: '[MASKED]',
      newPhoneCode: '[MASKED]',
      oldPhoneCode: '[MASKED]',
      new_phone_code: '[MASKED]',
      old_phone_code: '[MASKED]',
      credentialToken: '[MASKED]',
      keep: 'ok',
    })
  })

  it('maskSensitiveFields 默认键也覆盖 credential / newPhoneCode / oldPhoneCode', () => {
    expect(
      maskSensitiveFields({
        credential: 'secret-credential',
        newPhoneCode: '654321',
        oldPhoneCode: '123456',
        phone: '13812345678',
        remark: 'keep',
      }),
    ).toEqual({
      credential: '[MASKED]',
      newPhoneCode: '[MASKED]',
      oldPhoneCode: '[MASKED]',
      phone: '138****5678',
      remark: 'keep',
    })
  })
})

describe('scrubSensitiveLogText', () => {
  it('清洗 PG 唯一键 detail 与 JSON 形态的凭据值', () => {
    const scrubbed = scrubSensitiveLogText('Key (jti)=(abc) already exists; {"reauthToken":"def"}')

    expect(scrubbed).not.toContain('abc')
    expect(scrubbed).not.toContain('def')
    expect(scrubbed).toContain('(jti)=[MASKED]')
    expect(scrubbed).toContain('"reauthToken":"[MASKED]"')
  })

  it('清洗设备确认 verifier 的 key=value 与 JSON 形态', () => {
    const scrubbed = scrubSensitiveLogText(
      'claim failed: verifier=LEAK_VERIFIER; {"verifier":"LEAK_VERIFIER_JSON"}',
    )

    expect(scrubbed).not.toContain('LEAK_VERIFIER')
    expect(scrubbed).not.toContain('LEAK_VERIFIER_JSON')
    expect(scrubbed).toContain('verifier=[MASKED]')
    expect(scrubbed).toContain('"verifier":"[MASKED]"')
  })

  it('清洗 credential / newPhoneCode / oldPhoneCode 的 key=value 与 JSON 形态', () => {
    const scrubbed = scrubSensitiveLogText(
      'google credential=LEAK_CRED {"newPhoneCode":"LEAK_NEW","oldPhoneCode":"LEAK_OLD"}',
    )

    expect(scrubbed).not.toContain('LEAK_CRED')
    expect(scrubbed).not.toContain('LEAK_NEW')
    expect(scrubbed).not.toContain('LEAK_OLD')
    expect(scrubbed).toContain('credential=[MASKED]')
    expect(scrubbed).toContain('"newPhoneCode":"[MASKED]"')
    expect(scrubbed).toContain('"oldPhoneCode":"[MASKED]"')
  })

  it('普通文案与空串原样保留', () => {
    expect(scrubSensitiveLogText('duplicate key value violates unique constraint')).toBe(
      'duplicate key value violates unique constraint',
    )
    expect(scrubSensitiveLogText('')).toBe('')
  })
})
