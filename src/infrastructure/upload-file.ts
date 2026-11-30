import { lstat, open, realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import { isLocalFilePath } from './lmc-save-path.ts'

export const mailAttachmentLimit = 10 * 1024 * 1024
export const lmcUploadLimit = 10 * 1024 * 1024
export interface UploadFile { name: string; bytes: Buffer }

export class UploadFileError extends Error {
  readonly code: 'invalid_file_path' | 'file_unavailable' | 'upload_too_large'
  constructor(code: UploadFileError['code'], message: string) { super(message); this.code = code }
}

export async function readUploadFile(path: string, maxBytes: number): Promise<UploadFile> {
  if (!isLocalFilePath(path)) throw new UploadFileError('invalid_file_path', '请提供含文件名的本机绝对路径。')
  const unavailable = () => new UploadFileError('file_unavailable', '无法读取本机文件，请确认它是可访问的普通文件。')
  try {
    const target = await realpath(path)
    if (!isLocalFilePath(target)) throw unavailable()
    const expected = await lstat(target)
    if (!expected.isFile()) throw unavailable()
    const handle = await open(target, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.dev !== expected.dev || info.ino !== expected.ino) throw unavailable()
      if (info.size > maxBytes) throw new UploadFileError('upload_too_large', '文件超过本次上传的大小限制。')
      const bytes = Buffer.alloc(info.size + 1)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (bytesRead === 0) break
        offset += bytesRead
      }
      const after = await handle.stat()
      if (offset !== info.size || after.mtimeMs !== info.mtimeMs) throw unavailable()
      return { name: basename(path), bytes: bytes.subarray(0, offset) }
    } finally { await handle.close() }
  } catch (error) {
    throw error instanceof UploadFileError ? error : unavailable()
  }
}
