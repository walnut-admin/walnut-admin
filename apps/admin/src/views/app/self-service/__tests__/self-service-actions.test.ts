import { describe, expect, it, vi } from 'vitest'
import {
  isValidSelfServiceAge,
  readSelfServiceActionErrorMessage,
  runSelfServiceIdentityBind,
  runSelfServiceIdentitySendCode,
  runSelfServiceOAuthUnbind,
  runSelfServiceProfileSave,
  runSelfServiceTotpToggle,
} from '../self-service-actions'

describe('self-service 动作：访客门禁与错误文案', () => {
  it('readSelfServiceActionErrorMessage 依次取 msg / response.data.msg / message，空值回落', () => {
    expect(readSelfServiceActionErrorMessage({ msg: '服务器提示' }, 'fallback')).toBe('服务器提示')
    expect(
      readSelfServiceActionErrorMessage({ response: { data: { msg: '嵌套提示' } } }, 'f'),
    ).toBe('嵌套提示')
    expect(readSelfServiceActionErrorMessage(new Error('boom'), 'fallback')).toBe('boom')
    expect(readSelfServiceActionErrorMessage({ message: '   ' }, 'fallback')).toBe('fallback')
    expect(readSelfServiceActionErrorMessage(undefined, 'fallback')).toBe('fallback')
  })
})

describe('self-service 资料保存：年龄校验与保存失败路径', () => {
  it('年龄留空合法；填写必须是 1..150 的整数', () => {
    expect(isValidSelfServiceAge(null)).toBe(true)
    expect(isValidSelfServiceAge(undefined)).toBe(true)
    expect(isValidSelfServiceAge(1)).toBe(true)
    expect(isValidSelfServiceAge(150)).toBe(true)
    expect(isValidSelfServiceAge(0)).toBe(false)
    expect(isValidSelfServiceAge(151)).toBe(false)
    expect(isValidSelfServiceAge(18.5)).toBe(false)
    expect(isValidSelfServiceAge(Number.NaN)).toBe(false)
  })

  it('只读访客 / 无更新权限 / 保存中：跳过且不调用 API', async () => {
    const update = vi.fn(async () => true)
    const refresh = vi.fn()
    for (const deps of [
      { readOnly: true, canUpdateProfile: true, busy: false },
      { readOnly: false, canUpdateProfile: false, busy: false },
      { readOnly: false, canUpdateProfile: true, busy: true },
    ]) {
      await expect(
        runSelfServiceProfileSave({
          ...deps,
          form: { nickName: 'Alice', bio: 'bio', age: 20 },
          update,
          refresh,
          onSuccess: vi.fn(),
          onFailure: vi.fn(),
        }),
      ).resolves.toBe('skipped')
    }
    expect(update).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('年龄越界：返回 invalid（不调用 API / 不刷新）', async () => {
    const update = vi.fn(async () => true)
    const refresh = vi.fn()
    const onStart = vi.fn()
    const onFinish = vi.fn()

    const res = await runSelfServiceProfileSave({
      readOnly: false,
      canUpdateProfile: true,
      busy: false,
      form: { nickName: 'Alice', bio: '', age: 151 },
      update,
      refresh,
      onStart,
      onSuccess: vi.fn(),
      onFailure: vi.fn(),
      onFinish,
    })

    expect(res).toBe('invalid')
    expect(update).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    expect(onStart).not.toHaveBeenCalled()
    expect(onFinish).not.toHaveBeenCalled()
  })

  it('成功：提交白名单字段（裁剪）并刷新；可清空年龄', async () => {
    const update = vi.fn(async () => true)
    const refresh = vi.fn(async () => {})
    const onStart = vi.fn()
    const onFinish = vi.fn()
    const onSuccess = vi.fn()

    const res = await runSelfServiceProfileSave({
      readOnly: false,
      canUpdateProfile: true,
      busy: false,
      form: { nickName: '  Alice  ', bio: '  hello  ', age: null },
      update,
      refresh,
      onStart,
      onSuccess,
      onFailure: vi.fn(),
      onFinish,
    })

    expect(res).toBe('done')
    expect(update).toHaveBeenCalledExactlyOnceWith({
      nickName: 'Alice',
      description: 'hello',
      age: null,
    })
    expect(onSuccess).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledOnce()
    expect(onStart).toHaveBeenCalledOnce()
    expect(onFinish).toHaveBeenCalledOnce()
  })

  it('保存失败：交给 onFailure、不刷新、仍清理 loading', async () => {
    const refresh = vi.fn()
    const onSuccess = vi.fn()
    const onFailure = vi.fn()
    const onFinish = vi.fn()
    const error = new Error('save failed')

    const res = await runSelfServiceProfileSave({
      readOnly: false,
      canUpdateProfile: true,
      busy: false,
      form: { nickName: 'Alice', bio: 'bio', age: 30 },
      update: vi.fn(async () => {
        throw error
      }),
      refresh,
      onStart: vi.fn(),
      onSuccess,
      onFailure,
      onFinish,
    })

    expect(res).toBe('failed')
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(refresh).not.toHaveBeenCalled()
    expect(onFinish).toHaveBeenCalledOnce()
  })
})

describe('self-service 身份绑定动作', () => {
  it('发送验证码：只读访客跳过；空标识不合法；成功裁剪标识并进入下一步', async () => {
    const sendCode = vi.fn(async () => true)
    const onSent = vi.fn()
    const onFailure = vi.fn()
    const base = {
      busy: false,
      type: 'emailAddress' as const,
      sendCode,
      onSent,
      onFailure,
    }

    await expect(
      runSelfServiceIdentitySendCode({
        ...base,
        readOnly: true,
        identifier: 'a@example.com',
      }),
    ).resolves.toBe('skipped')
    await expect(
      runSelfServiceIdentitySendCode({ ...base, readOnly: false, identifier: '   ' }),
    ).resolves.toBe('invalid')
    expect(sendCode).not.toHaveBeenCalled()

    await expect(
      runSelfServiceIdentitySendCode({
        ...base,
        readOnly: false,
        identifier: '  a@example.com  ',
      }),
    ).resolves.toBe('done')
    expect(sendCode).toHaveBeenCalledExactlyOnceWith({
      type: 'emailAddress',
      identifier: 'a@example.com',
    })
    expect(onSent).toHaveBeenCalledOnce()
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('发送验证码失败：交给 onFailure、不推进步骤', async () => {
    const onSent = vi.fn()
    const onFailure = vi.fn()
    const onFinish = vi.fn()
    const error = new Error('send failed')

    const res = await runSelfServiceIdentitySendCode({
      readOnly: false,
      busy: false,
      type: 'phoneNumber',
      identifier: '13800000000',
      sendCode: vi.fn(async () => {
        throw error
      }),
      onStart: vi.fn(),
      onSent,
      onFailure,
      onFinish,
    })

    expect(res).toBe('failed')
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error)
    expect(onSent).not.toHaveBeenCalled()
    expect(onFinish).toHaveBeenCalledOnce()
  })

  it('确认绑定：只读 / 缺标识或验证码跳过；成功带 setAsSecurity=true 并刷新', async () => {
    const bind = vi.fn(async () => true)
    const onSuccess = vi.fn()
    const onFailure = vi.fn()
    const base = {
      busy: false,
      type: 'emailAddress' as const,
      identifier: ' a@example.com ',
      verifyCode: ' 123456 ',
      bind,
      onSuccess,
      onFailure,
    }

    await expect(
      runSelfServiceIdentityBind({ ...base, readOnly: true, identifier: 'a@example.com' }),
    ).resolves.toBe('skipped')
    await expect(
      runSelfServiceIdentityBind({ ...base, readOnly: false, identifier: '  ' }),
    ).resolves.toBe('invalid')
    await expect(
      runSelfServiceIdentityBind({ ...base, readOnly: false, verifyCode: '  ' }),
    ).resolves.toBe('invalid')
    expect(bind).not.toHaveBeenCalled()

    await expect(runSelfServiceIdentityBind({ ...base, readOnly: false })).resolves.toBe('done')
    expect(bind).toHaveBeenCalledExactlyOnceWith({
      type: 'emailAddress',
      identifier: 'a@example.com',
      verifyCode: '123456',
      setAsSecurity: true,
    })
    expect(onSuccess).toHaveBeenCalledOnce()
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('确认绑定失败：交给 onFailure、不触发成功刷新', async () => {
    const onSuccess = vi.fn()
    const onFailure = vi.fn()
    const onFinish = vi.fn()
    const error = { response: { data: { msg: '验证码错误' } } }

    const res = await runSelfServiceIdentityBind({
      readOnly: false,
      busy: false,
      type: 'phoneNumber',
      identifier: '13800000000',
      verifyCode: '000000',
      bind: vi.fn(async () => {
        throw error
      }),
      onStart: vi.fn(),
      onSuccess,
      onFailure,
      onFinish,
    })

    expect(res).toBe('failed')
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onFinish).toHaveBeenCalledOnce()
  })
})

describe('self-service 第三方 OAuth 解绑', () => {
  it('只读访客 / 进行中：跳过且不弹确认框、不调用解绑', async () => {
    const confirm = vi.fn(async () => true)
    const unbind = vi.fn(async () => true)

    await expect(
      runSelfServiceOAuthUnbind({
        readOnly: true,
        busy: false,
        provider: 'github',
        confirm,
        unbind,
        onSuccess: vi.fn(),
        onFailure: vi.fn(),
      }),
    ).resolves.toBe('skipped')
    await expect(
      runSelfServiceOAuthUnbind({
        readOnly: false,
        busy: true,
        provider: 'github',
        confirm,
        unbind,
        onSuccess: vi.fn(),
        onFailure: vi.fn(),
      }),
    ).resolves.toBe('skipped')
    expect(confirm).not.toHaveBeenCalled()
    expect(unbind).not.toHaveBeenCalled()
  })

  it('取消确认：不调用解绑', async () => {
    const unbind = vi.fn(async () => true)
    const res = await runSelfServiceOAuthUnbind({
      readOnly: false,
      busy: false,
      provider: 'gitee',
      confirm: vi.fn(async () => false),
      unbind,
      onSuccess: vi.fn(),
      onFailure: vi.fn(),
    })

    expect(res).toBe('cancelled')
    expect(unbind).not.toHaveBeenCalled()
  })

  it('确认后解绑并刷新绑定列表；finally 清理进行中状态', async () => {
    const calls: string[] = []
    const unbind = vi.fn(async (provider: string) => {
      calls.push(`unbind:${provider}`)
      return true
    })
    const onSuccess = vi.fn(async () => {
      calls.push('reload')
    })

    const res = await runSelfServiceOAuthUnbind({
      readOnly: false,
      busy: false,
      provider: 'github',
      confirm: vi.fn(async () => true),
      unbind,
      onStart: () => calls.push('start'),
      onSuccess,
      onFailure: vi.fn(),
      onFinish: () => calls.push('finish'),
    })

    expect(res).toBe('done')
    expect(calls).toEqual(['start', 'unbind:github', 'reload', 'finish'])
    expect(onSuccess).toHaveBeenCalledOnce()
  })

  it('解绑失败：交给 onFailure、不刷新、清理进行中状态', async () => {
    const onSuccess = vi.fn()
    const onFailure = vi.fn()
    const onFinish = vi.fn()
    const error = new Error('unbind failed')

    const res = await runSelfServiceOAuthUnbind({
      readOnly: false,
      busy: false,
      provider: 'google-one-tap',
      confirm: vi.fn(async () => true),
      unbind: vi.fn(async () => {
        throw error
      }),
      onStart: vi.fn(),
      onSuccess,
      onFailure,
      onFinish,
    })

    expect(res).toBe('failed')
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onFinish).toHaveBeenCalledOnce()
  })
})

describe('self-service TOTP 启停', () => {
  it('visitor-only / 未绑定 / 进行中：跳过且不弹确认框', async () => {
    const confirm = vi.fn(async () => true)
    const updateStatus = vi.fn(async () => true)

    for (const deps of [
      { readOnly: true, busy: false, status: { status: true, verified: true } },
      { readOnly: false, busy: true, status: { status: true, verified: true } },
      { readOnly: false, busy: false, status: { status: true, verified: false } },
      { readOnly: false, busy: false, status: null },
    ]) {
      await expect(
        runSelfServiceTotpToggle({
          ...deps,
          confirm,
          updateStatus,
          onSuccess: vi.fn(),
          onFailure: vi.fn(),
        }),
      ).resolves.toBe('skipped')
    }
    expect(confirm).not.toHaveBeenCalled()
    expect(updateStatus).not.toHaveBeenCalled()
  })

  it('已启用 → 确认停用并提交 false；已停用 → 确认启用并提交 true', async () => {
    const confirm = vi.fn(async () => true)
    const updateStatus = vi.fn(async () => true)
    const onSuccess = vi.fn(async () => {})

    await expect(
      runSelfServiceTotpToggle({
        readOnly: false,
        busy: false,
        status: { status: true, verified: true },
        confirm,
        updateStatus,
        onSuccess,
        onFailure: vi.fn(),
      }),
    ).resolves.toBe('done')
    expect(confirm).toHaveBeenLastCalledWith(false)
    expect(updateStatus).toHaveBeenLastCalledWith(false)
    expect(onSuccess).toHaveBeenCalledTimes(1)

    await expect(
      runSelfServiceTotpToggle({
        readOnly: false,
        busy: false,
        status: { status: false, verified: true },
        confirm,
        updateStatus,
        onSuccess,
        onFailure: vi.fn(),
      }),
    ).resolves.toBe('done')
    expect(confirm).toHaveBeenLastCalledWith(true)
    expect(updateStatus).toHaveBeenLastCalledWith(true)
    expect(onSuccess).toHaveBeenCalledTimes(2)
  })

  it('取消确认：不调用更新接口', async () => {
    const updateStatus = vi.fn(async () => true)
    const res = await runSelfServiceTotpToggle({
      readOnly: false,
      busy: false,
      status: { status: true, verified: true },
      confirm: vi.fn(async () => false),
      updateStatus,
      onSuccess: vi.fn(),
      onFailure: vi.fn(),
    })

    expect(res).toBe('cancelled')
    expect(updateStatus).not.toHaveBeenCalled()
  })

  it('更新失败：交给 onFailure、不刷新、清理 loading', async () => {
    const onSuccess = vi.fn()
    const onFailure = vi.fn()
    const onFinish = vi.fn()
    const error = new Error('toggle failed')

    const res = await runSelfServiceTotpToggle({
      readOnly: false,
      busy: false,
      status: { status: true, verified: true },
      confirm: vi.fn(async () => true),
      updateStatus: vi.fn(async () => {
        throw error
      }),
      onStart: vi.fn(),
      onSuccess,
      onFailure,
      onFinish,
    })

    expect(res).toBe('failed')
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(onFinish).toHaveBeenCalledOnce()
  })
})
