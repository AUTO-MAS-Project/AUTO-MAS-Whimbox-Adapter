const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const test = require('node:test')
const { runInNewContext } = require('node:vm')

const source = readFileSync(process.argv[2], 'utf8')

function mountAccount() {
  const h = (type, props, children) => ({ type, props, children })
  const ref = value => ({ value })
  const watchers = []
  const vue = {
    h,
    ref,
    shallowRef: ref,
    computed: get => ({ get value() { return get() } }),
    defineComponent: declaration => declaration,
    shallowReactive: value => value,
    watch(source, callback, options) {
      const read = Array.isArray(source) ? () => source.map(item => item.value) : source
      watchers.push(() => callback(read()))
      if (options?.immediate) callback(read())
    },
  }
  const antd = new Proxy({}, { get: (_, name) => name })
  const account = runInNewContext(source + '\n__AUTO_MAS_PLUGIN_MODULE__', {
    __AUTO_MAS_HOST__: { vue, antd, blocks: {}, ui: { SectionCard: 'SectionCard' }, icons: {} },
  })
  const writes = []
  const persisted = {
    Task: {
      Options: '{"count":2,"other":true}',
      Catalog: '{"options":[{"key":"count","field_type":"int","default":1}]}',
    },
    Notify: { Enabled: true, IfSendMail: true, ToAddress: 'old@example.invalid' },
  }
  let leaveGuard
  const panel = {
    locked: ref(false),
    busy: ref(false),
    values: ref(structuredClone(persisted)),
    configRevision: ref(0),
    nativeSessionActive: ref(true),
    fieldErrors: ref({}),
    t: key => key,
    notify() { if (this.rejectNotice) throw new Error('notification unavailable') },
    registerBeforeLeave(guard) { leaveGuard = guard },
    async saveConfig(changes, phase) {
      if (phase === 'draft' && this.draftBarrier) await this.draftBarrier
      if (this.locked.value || this.busy.value) return { ok: false, message: 'read only' }
      const copied = JSON.parse(JSON.stringify(changes))
      for (const { group, field, value } of copied) this.values.value[group][field] = value
      if (phase === 'draft') return { ok: true }
      const dirty = copied.filter(({ group, field, value }) => persisted[group][field] !== value)
      writes.push(...dirty)
      if (dirty.length && this.rejectWrite) return { ok: false, message: 'save rejected' }
      for (const { group, field, value } of dirty) persisted[group][field] = value
      return { ok: true }
    },
  }
  const render = account.setup({ panel })
  const children = new Map()
  function* nodes(node) {
    if (!node) return
    if (Array.isArray(node)) {
      for (const child of node) yield* nodes(child)
      return
    }
    if (node.type?.setup) {
      if (!children.has(node.type)) children.set(node.type, node.type.setup(node.props))
      yield* nodes(children.get(node.type)())
      return
    }
    yield node
    yield* nodes(node.children?.default?.() ?? node.children)
  }

  return {
    panel,
    writes,
    persisted,
    control(type) { return [...nodes(render())].find(node => node.type === type).props },
    readback() {
      panel.configRevision.value++
      for (const update of watchers) update()
    },
    async leave(confirmed) {
      try {
        const canLeave = await leaveGuard({ confirm: async () => {
          if (panel.locked.value || panel.busy.value) throw new Error('read only')
          return { confirmed }
        } })
        if (canLeave === false) return false
      } catch {
        // A thrown plugin guard does not prevent host navigation.
      }
      return confirmed || JSON.stringify(panel.values.value) === JSON.stringify(persisted)
    },
  }
}

test('blocks leaving when the lock prevents staging a task option', async () => {
  const { panel, control, writes, persisted, leave, readback } = mountAccount()
  assert.equal(control('InputNumber').value, 2)
  let releaseDraft
  panel.draftBarrier = new Promise(resolve => { releaseDraft = resolve })
  control('InputNumber')['onUpdate:value'](0)

  panel.locked.value = true
  releaseDraft()
  assert.equal(control('InputNumber').disabled, true)
  await control('InputNumber').onBlur()
  assert.deepEqual(writes, [])
  persisted.Task.Options = panel.values.value.Task.Options = '{"count":3,"other":false}'
  readback()

  assert.equal(control('InputNumber').value, 0)
  assert.equal(await leave(true), false)
  panel.rejectNotice = true
  assert.equal(await leave(true), false)
  panel.rejectNotice = false
  panel.locked.value = false
  await control('InputNumber').onBlur()
  assert.deepEqual(writes, [{ group: 'Task', field: 'Options', value: '{"count":0,"other":false}' }])
  assert.equal(await leave(false), true)

  control('InputNumber')['onUpdate:value'](null)
  assert.equal(control('InputNumber').value, null)
  await control('InputNumber').onBlur()
  assert.deepEqual(JSON.parse(persisted.Task.Options), { other: false })
  assert.equal(control('InputNumber').value, 1)
})

test('retries a recipient commit that the host staged but did not persist', async () => {
  const { panel, control, writes, persisted, leave } = mountAccount()
  control('Input')['onUpdate:value']('new@example.invalid')
  assert.deepEqual(writes, [])
  panel.rejectWrite = true
  await control('Input').onBlur()
  assert.equal(panel.values.value.Notify.ToAddress, 'new@example.invalid')
  assert.equal(persisted.Notify.ToAddress, 'old@example.invalid')
  assert.equal(await leave(false), false)
  assert.equal(await leave(true), true)

  panel.rejectWrite = false
  await control('Input').onBlur()
  assert.equal(writes.length, 2)
  assert.equal(persisted.Notify.ToAddress, 'new@example.invalid')
  assert.equal(await leave(false), true)
})
