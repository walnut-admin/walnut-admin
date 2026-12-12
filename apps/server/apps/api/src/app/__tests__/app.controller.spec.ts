import type { TestingModule } from '@nestjs/testing'
import { Reflector } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { WalnutAdminConstDecoratorDeviceFreeKey } from '@walnut-server/guards'
import { I18nService } from 'nestjs-i18n'
import { beforeAll, describe, expect, it } from 'vitest'

import { AppController } from '../app.controller'
import { AppService } from '../app.service'

describe('appController', () => {
  let app: TestingModule

  beforeAll(async () => {
    app = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        {
          provide: I18nService,
          useValue: { t: (_key: string) => 'Hello World!' },
        },
      ],
    }).compile()
  })

  describe('getHello', () => {
    it('should return the i18n-translated greeting', async () => {
      const appController = app.get(AppController)
      expect(await appController.getHello()).toBe('Hello World!')
    })
  })

  describe('@DeviceFree 收窄', () => {
    it('只有匿名探活 `/` 免设备校验；`/auth` 与 `/deps` 保留设备校验', () => {
      const reflector = new Reflector()

      expect(reflector.get<boolean>(WalnutAdminConstDecoratorDeviceFreeKey, AppController)).toBe(
        undefined,
      )
      expect(
        reflector.get<boolean>(
          WalnutAdminConstDecoratorDeviceFreeKey,
          methodOf(AppController, 'getHello'),
        ),
      ).toBe(true)
      expect(
        reflector.get<boolean>(
          WalnutAdminConstDecoratorDeviceFreeKey,
          methodOf(AppController, 'getHelloWithAuth'),
        ),
      ).toBeUndefined()
      expect(
        reflector.get<boolean>(
          WalnutAdminConstDecoratorDeviceFreeKey,
          methodOf(AppController, 'getPkgDeps'),
        ),
      ).toBeUndefined()
    })
  })
})

/** 从原型上取方法函数（metadata 挂在 descriptor.value 上；避免 unbound-method 规则） */
function methodOf(controller: { prototype: object }, name: string): (...args: never[]) => unknown {
  const descriptor = Object.getOwnPropertyDescriptor(controller.prototype, name)
  if (typeof descriptor?.value !== 'function') {
    throw new TypeError(`${name} method not found`)
  }

  return descriptor.value as (...args: never[]) => unknown
}
