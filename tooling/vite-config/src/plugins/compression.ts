import { compression } from 'vite-plugin-compression2'

export function createCompressionPlugin() {
  return compression({
    algorithms: ['gzip', 'brotliCompress'],
    // 1KB 以下的产物不预压缩：这类文件在 HTTP 层本来就该走动态压缩，预压缩的传输收益
    // 抵不过每个文件多出一份 .gz + .br 的磁盘/发布开销。阈值按**原始字节**判定（插件口径）。
    threshold: 1024,
  })
}
