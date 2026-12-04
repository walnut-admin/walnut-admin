// miniprogram-automator 0.13.0 不带类型声明（package.json 无 types/typings）。
// 只声明本用例真正用到的最小形状，避免为一个 e2e 依赖引 @types 层。
declare module 'miniprogram-automator' {
  export interface AutomatorElement {
    text(): Promise<string>
    attribute(name: string): Promise<string | null>
  }

  export interface AutomatorPage {
    waitFor(duration: number): Promise<void>
    $(selector: string): Promise<AutomatorElement | null>
    $$(selector: string): Promise<AutomatorElement[]>
  }

  export interface MiniProgram {
    reLaunch(url: string): Promise<AutomatorPage>
    currentPage(): Promise<AutomatorPage>
    close(): Promise<void>
  }

  export interface LaunchOptions {
    cliPath: string
    projectPath: string
    port?: number
  }

  const automator: {
    launch(options: LaunchOptions): Promise<MiniProgram>
  }

  export default automator
}
