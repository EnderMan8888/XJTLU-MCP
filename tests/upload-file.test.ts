import assert from 'node:assert/strict'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { readUploadFile } from '../src/infrastructure/upload-file.ts'

it('reads only an explicitly addressed local file and enforces the size budget', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xjtlu-upload-'))
  const path = join(directory, '报告.pdf')
  t.after(async () => { await rm(path, { force: true }); await rmdir(directory) })
  const bytes = Buffer.from([0, 1, 0xff])
  await writeFile(path, bytes)
  assert.deepEqual(await readUploadFile(path, 3), { name: '报告.pdf', bytes })
  await assert.rejects(readUploadFile(path, 2), { code: 'upload_too_large' })
  await assert.rejects(readUploadFile('报告.pdf', 3), { code: 'invalid_file_path' })
  await assert.rejects(readUploadFile(directory, 3), { code: 'file_unavailable' })
})
