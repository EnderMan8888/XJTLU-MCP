import { it } from 'node:test'
import assert from 'node:assert/strict'
import { watchState } from '../src/renderer/src/live-state.ts'

it('never replaces live desktop data with a late IPC snapshot or a stale read error', async () => {
  for (const read of [async () => 'old', async () => { throw Error('old') }]) {
    let update!: (value: string) => void
    const seen: string[] = []
    const stop = watchState<string>(fn => { update = fn; return () => seen.push('off') },
      read, item => seen.push(item), () => seen.push('error'))
    update('new')
    await Promise.resolve()
    update('newest')
    stop()
    update('stale')
    assert.deepEqual(seen, ['new', 'newest', 'off'])
  }
})

it('applies initial state only while the page is mounted', async () => {
  const values: number[] = []
  const subscribe = () => () => {}
  const watch = () => watchState<number>(subscribe, async () => 1, value => values.push(value), () => assert.fail())
  watch()()
  const stop = watch()
  await Promise.resolve()
  stop()
  assert.deepEqual(values, [1])
})
