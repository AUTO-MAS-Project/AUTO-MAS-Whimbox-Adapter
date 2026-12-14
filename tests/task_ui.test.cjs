const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const test = require('node:test')
const { runInNewContext } = require('node:vm')

const source = readFileSync(process.argv[2], 'utf8')

function mountTasks() {
  const h = (type, props, children) => ({ type, props, children })
  const ref = value => ({ value })
  const watchers = []
  const vue = {
    h,
    ref,
    shallowRef: ref,
    computed: get => ({ get value() { return get() } }),
    defineComponent: declaration => declaration,
    watch: (source, callback) => watchers.push(() => callback(source.value)),
  }
  const antd = new Proxy({}, { get: (_, name) => name })
  const tasks = runInNewContext(source + '\n__AUTO_MAS_PLUGIN_MODULE__', {
    __AUTO_MAS_HOST__: { vue, antd, blocks: {}, ui: {}, controls: {} },
  })
  const writes = []
  const persisted = {
    Task: {
      Options: '{"count":2,"other":true}',
      Catalog: JSON.stringify({ options: [
        { key: 'count', field_type: 'int', default: 1 },
        { key: 'other', field_type: 'bool', default: true },
        { key: 'target', field_type: 'select', default: 'a', options: ['a', 'b'] },
      ] }),
    },
  }
  let leaveGuard
  const panel = {
    locked: ref(false),
    busy: ref(false),
    values: ref(structuredClone(persisted)),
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
  const render = tasks.setup({ panel })
  function* nodes(node) {
    if (!node) return
    if (Array.isArray(node)) {
      for (const child of node) yield* nodes(child)
      return
    }
    yield node
    yield* nodes(node.children?.default?.() ?? node.children)
  }

  return {
    panel,
    writes,
    persisted,
    control(type) { return [...nodes(render())].find(node => node.type === type)?.props },
    setLocked(locked) {
      panel.locked.value = locked
      return Promise.all(watchers.map(update => update()))
    },
    async leave(confirmed) {
      const confirm = async () => {
        if (panel.locked.value || panel.busy.value) throw new Error('read only')
        return { confirmed }
      }
      // The host checks its own draft even if a plugin guard throws.
      const allowed = await Promise.resolve().then(() => leaveGuard({ confirm })).catch(() => true)
      return allowed !== false && (confirmed || JSON.stringify(panel.values.value) === JSON.stringify(persisted))
    },
  }
}

test('preserves and merges an unaccepted option when the configuration lock changes', async () => {
  const { panel, control, writes, persisted, leave, setLocked } = mountTasks()
  assert.equal(control('InputNumber').value, 2)
  let releaseDraft
  panel.draftBarrier = new Promise(resolve => { releaseDraft = resolve })
  control('InputNumber')['onUpdate:value'](0)

  setLocked(true)
  releaseDraft()
  assert.equal(control('InputNumber').disabled, true)
  await control('InputNumber').onBlur()
  assert.deepEqual(writes, [])
  persisted.Task.Options = panel.values.value.Task.Options = '{"count":3,"other":false}'

  assert.equal(control('InputNumber').value, 0)
  assert.equal(await leave(true), false)
  panel.rejectNotice = true
  assert.equal(await leave(true), false)
  panel.rejectNotice = false
  await setLocked(false)
  assert.equal(control('InputNumber').value, 0)
  assert.deepEqual(JSON.parse(panel.values.value.Task.Options), { count: 0, other: false })
  assert.deepEqual(JSON.parse(persisted.Task.Options), { count: 3, other: false })
  assert.deepEqual(writes, [])
  assert.equal(control('Alert'), undefined)
  assert.equal(await leave(false), false)
  await control('InputNumber').onBlur()
  assert.deepEqual(writes, [{ group: 'Task', field: 'Options', value: '{"count":0,"other":false}' }])
  assert.equal(control('Alert'), undefined)
  assert.equal(await leave(false), true)

  control('InputNumber')['onUpdate:value'](null)
  assert.equal(control('InputNumber').value, null)
  await control('InputNumber').onBlur()
  assert.deepEqual(JSON.parse(persisted.Task.Options), { other: false })
  assert.equal(control('InputNumber').value, 1)
})

for (const [type, key, prop, value] of [
  ['Switch', 'other', 'checked', false],
  ['Select', 'target', 'value', 'b'],
]) {
  test('leaves a failed ' + type + ' edit in the host draft for the host Save action', async () => {
    const { panel, control, writes, persisted, leave } = mountTasks()
    panel.rejectWrite = true
    await control(type).onChange(value)
    assert.equal(control(type)[prop], value)
    assert.notEqual(JSON.parse(persisted.Task.Options)[key], value)
    assert.equal(await leave(false), false)

    panel.rejectWrite = false
    const draft = panel.values.value.Task.Options
    await panel.saveConfig([{ group: 'Task', field: 'Options', value: draft }], 'commit')
    assert.equal(JSON.parse(persisted.Task.Options)[key], value)
    assert.equal(writes.length, 2)
    assert.deepEqual(writes[0], writes[1])
    assert.equal(await leave(false), true)
  })
}
