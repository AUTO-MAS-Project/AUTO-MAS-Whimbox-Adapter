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
    computed: get => ({ get value() { return get() } }),
    defineComponent: declaration => declaration,
    shallowReactive: value => value,
    watch(source, callback, options) {
      watchers.push(() => callback(source()))
      if (options?.immediate) callback(source())
    },
  }
  const antd = new Proxy({}, { get: (_, name) => name })
  const account = runInNewContext(source + '\n__AUTO_MAS_PLUGIN_MODULE__', {
    __AUTO_MAS_HOST__: { vue, antd, blocks: {}, ui: { SectionCard: 'SectionCard' }, icons: {} },
  })
  const writes = []
  let leaveGuard
  const panel = {
    locked: ref(false),
    busy: ref(false),
    values: ref({
      Task: {
        Options: '{"count":2,"other":true}',
        Catalog: '{"options":[{"key":"count","field_type":"int","default":1}]}',
      },
      Notify: { Enabled: true, IfSendMail: true, ToAddress: 'old@example.invalid' },
    }),
    configRevision: ref(0),
    nativeSessionActive: ref(true),
    fieldErrors: ref({}),
    t: key => key,
    notify() {},
    registerBeforeLeave(guard) { leaveGuard = guard },
    async saveConfig(changes, phase) {
      assert.equal(phase, 'commit')
      const copied = JSON.parse(JSON.stringify(changes))
      writes.push(...copied)
      if (this.rejectWrite) return { ok: false, message: 'save rejected' }
      for (const { group, field, value } of copied) this.values.value[group][field] = value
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
    control(type) { return [...nodes(render())].find(node => node.type === type).props },
    readback() {
      panel.configRevision.value++
      for (const update of watchers) update()
    },
    async leave(confirmed) {
      return leaveGuard({ confirm: async () => ({ confirmed }) })
    },
  }
}

test('retains a task option through lock, blur and readback, then saves it after unlock', async () => {
  const { panel, control, writes, leave, readback } = mountAccount()
  assert.equal(control('InputNumber').value, 2)
  control('InputNumber')['onUpdate:value'](0)

  panel.locked.value = true
  assert.equal(control('InputNumber').disabled, true)
  await control('InputNumber').onBlur()
  assert.deepEqual(writes, [])
  panel.values.value.Task.Options = '{"count":3,"other":false}'
  readback()

  assert.equal(control('InputNumber').value, 0)
  assert.equal(await leave(false), false)
  panel.locked.value = false
  await control('InputNumber').onBlur()
  assert.deepEqual(writes, [{ group: 'Task', field: 'Options', value: '{"count":0,"other":false}' }])
  assert.equal(await leave(false), true)
})

test('keeps an unsaved recipient across readback and a rejected commit', async () => {
  const { panel, control, writes, leave, readback } = mountAccount()
  control('Input')['onUpdate:value']('new@example.invalid')
  panel.busy.value = true
  await control('Input').onBlur()
  assert.deepEqual(writes, [])

  panel.values.value.Notify.ToAddress = 'updated@example.invalid'
  readback()
  panel.busy.value = false
  assert.equal(control('Input').value, 'new@example.invalid')
  panel.rejectWrite = true
  await control('Input').onBlur()
  assert.equal(control('Input').value, 'new@example.invalid')
  assert.equal(await leave(false), false)
  assert.equal(await leave(true), true)

  panel.rejectWrite = false
  await control('Input').onBlur()
  assert.equal(writes.length, 2)
  assert.equal(panel.values.value.Notify.ToAddress, 'new@example.invalid')
  assert.equal(await leave(false), true)
})
