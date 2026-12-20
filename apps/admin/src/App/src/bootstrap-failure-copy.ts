/**
 * 启动失败屏的纯文案决策（可单测；不碰 DOM）。
 *
 * 背景：bootstrap 的 `sign` 步骤同时覆盖设备登记 / sign challenge / sign initial / aes-key；
 * 只要链上任何一步失败，错误屏都写「失败的步骤：sign」。无头/内置浏览器（UA 含
 * HeadlessChrome）会在 `/system/device/initial` 就被 isbot 判 40608 Bot Detected；前端把
 * 40608 映射成 `Not Allowed` 后，用户看到的就是「sign / Not Allowed」，很容易误读成
 * 「签名算法失败 / OPAQUE 密钥错误」。这里把 40608 单独翻译成可行动的风控说明。
 */
export interface IBootstrapFailureCopyInput {
  step: string
  message: string
  code?: number | undefined
}

export interface IBootstrapFailureCopy {
  title: string
  stepLabel: string
  detail: string
  hint: string
}

export function getBootstrapFailureCopy(input: IBootstrapFailureCopyInput): IBootstrapFailureCopy {
  if (input.code === 40608) {
    return {
      title: '当前浏览器被风控拦截',
      stepLabel:
        input.step === 'sign'
          ? '失败的步骤：sign（设备登记 / 签名握手）'
          : `失败的步骤：${input.step}`,
      detail:
        '[40608] Bot Detected —— 浏览器 User-Agent 被识别为自动化 / 无头浏览器（如 HeadlessChrome）。\n' +
        '这不是签名算法失败（40112/40113），也不是数据库、Redis 或 OPAQUE 密钥故障。',
      hint:
        '请改用普通 Chrome / Edge / Firefox / Safari 打开本页面。' +
        'DSH 内置的无头浏览器 UA 会触发该风控策略；生产不会为无头 UA 放行。',
    }
  }

  return {
    title: '应用启动失败',
    stepLabel: `失败的步骤：${input.step}`,
    detail: input.message,
    hint:
      '完整堆栈在浏览器控制台。本地最常见的原因：后端没起、或 Mongo 是空库' +
      '（语言包/设备初始化都会拿不到数据）。',
  }
}
