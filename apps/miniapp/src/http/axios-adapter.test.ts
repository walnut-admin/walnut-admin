import { describe, expect, it } from 'vitest'
import { parseResponseBody, toAxiosRequestConfig, toHttpResponseLike } from './axios-adapter'

describe('toAxiosRequestConfig', () => {
  it('get 请求不携带 data / header 字段', () => {
    expect(
      toAxiosRequestConfig({
        url: '/system/locale/message/zh_CN',
        method: 'GET',
      }),
    ).toEqual({
      url: '/system/locale/message/zh_CN',
      method: 'GET',
    })
  })

  it('data 与 header 原样映射为 axios 的 data / headers', () => {
    expect(
      toAxiosRequestConfig({
        url: '/x',
        method: 'POST',
        data: { a: 1 },
        header: { 'X-Trace': 't-1' },
      }),
    ).toEqual({
      url: '/x',
      method: 'POST',
      data: { a: 1 },
      headers: { 'X-Trace': 't-1' },
    })
  })
})

describe('parseResponseBody', () => {
  it('字符串响应体是 json 时解析为对象（非 JSON content-type 的兜底）', () => {
    expect(parseResponseBody('{"code":10000,"data":42}')).toEqual({ code: 10000, data: 42 })
  })

  it('非 JSON 字符串原样返回', () => {
    expect(parseResponseBody('<html>oops</html>')).toBe('<html>oops</html>')
  })

  it('非字符串响应体不处理', () => {
    const payload = { code: 10000, data: 1 }
    expect(parseResponseBody(payload)).toBe(payload)
  })
})

describe('toHttpResponseLike', () => {
  it('映射 status / data / headers 为 wx.request 同形结构', () => {
    expect(
      toHttpResponseLike({
        status: 200,
        data: { code: 10000, data: null },
        headers: { 'content-type': 'application/json' },
      }),
    ).toEqual({
      statusCode: 200,
      data: { code: 10000, data: null },
      header: { 'content-type': 'application/json' },
    })
  })

  it('axios headers 形态（带 toJSON）也能归一为普通记录', () => {
    const headers = {
      toJSON: () => ({ 'content-type': 'application/json', 'set-cookie': ['a=1', 'b=2'] }),
    }

    const response = toHttpResponseLike({ status: 201, data: '{"code":10000}', headers })

    expect(response.statusCode).toBe(201)
    expect(response.data).toEqual({ code: 10000 })
    expect(response.header).toEqual({
      'content-type': 'application/json',
      'set-cookie': 'a=1, b=2',
    })
  })

  it('空 headers 归一为 undefined', () => {
    expect(toHttpResponseLike({ status: 204, data: '' }).header).toBeUndefined()
  })
})
