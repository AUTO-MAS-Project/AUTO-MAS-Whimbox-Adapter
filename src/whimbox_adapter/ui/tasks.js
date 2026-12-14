var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const { vue, antd, ui, blocks, controls } = globalThis.__AUTO_MAS_HOST__
  const { defineComponent, h, ref, shallowRef, computed, watch } = vue

  function parseJson(raw, fallback) {
    if (typeof raw !== 'string') return fallback
    try {
      return JSON.parse(raw) ?? fallback
    } catch {
      return fallback
    }
  }

  function groupOptions(options) {
    // 与 beta.1 一样，同前缀的参数排在一起，显示分组不改变配置键。
    const groups = new Map()
    for (const option of options) {
      const [prefix, target] = option.key.split('_')
      const key = prefix === 'get' ? target ?? prefix : prefix
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(option)
    }
    return groups
  }

  function mergeOptions(raw, edits) {
    const values = new Map(Object.entries(parseJson(raw, {})))
    for (const [key, value] of edits) {
      if (value === null) values.delete(key)
      else values.set(key, value)
    }
    return Object.fromEntries(values)
  }

  return defineComponent({
    name: 'WhimboxTasksPanel',
    props: { panel: { type: Object, required: true } },
    setup({ panel }) {
      const t = panel.t
      const savingStep = ref(false)
      const blankOption = ref(null)
      const pendingOptions = shallowRef(null)
      const handoffFailed = ref(false)
      const disabled = computed(() => panel.locked.value || panel.busy.value || savingStep.value)
      const task = computed(() => panel.values.value.Task || {})
      const options = computed(() => mergeOptions(task.value.Options, pendingOptions.value ?? []))
      const stepsEnabled = computed(() => parseJson(task.value.Tasks, {}))
      let attempt

      async function write(field, value, phase = 'commit') {
        try {
          const result = await panel.saveConfig([{ group: 'Task', field, value }], phase)
          if (!result.ok && phase === 'commit') panel.notify('error', result.message || t('panel.tasks.saveFailed'))
          return result.ok
        } catch (error) {
          if (phase === 'commit') panel.notify('error', error.message || t('panel.tasks.saveFailed'))
          return false
        }
      }

      async function saveStep(key, value) {
        if (disabled.value) return
        savingStep.value = true
        try {
          await write('Tasks', JSON.stringify({ ...stepsEnabled.value, [key]: value }))
        } finally {
          savingStep.value = false
        }
      }

      // 只暂留宿主还未接收的按键补丁。交接后的未保存提示与重试由宿主的保存栏处理。
      function handoffOptions() {
        const edits = pendingOptions.value
        if (!edits) return true
        if (attempt?.edits === edits) return attempt.result
        if (disabled.value) {
          handoffFailed.value = true
          return false
        }
        const result = write('Options', JSON.stringify(mergeOptions(task.value.Options, edits)), 'draft').then(ok => {
          if (pendingOptions.value === edits) {
            if (ok) pendingOptions.value = null
            handoffFailed.value = !ok
          }
          return ok
        }).finally(() => {
          if (attempt?.edits === edits) attempt = undefined
        })
        attempt = { edits, result }
        return result
      }

      function updateOption(key, value) {
        pendingOptions.value = new Map(pendingOptions.value).set(key, value)
        void handoffOptions()
      }

      async function commitOptions() {
        if (await handoffOptions() && !pendingOptions.value && !disabled.value) {
          await write('Options', task.value.Options)
        }
      }

      watch(disabled, locked => { if (!locked) return handoffOptions() })
      panel.registerBeforeLeave?.(() => {
        if (!pendingOptions.value) return true
        try {
          panel.notify('warning', t('panel.tasks.unstagedOptions'))
        } catch (error) {
          console.warn(error)
        }
        return false
      })

      function renderOptionControl(option) {
        const effective = options.value[option.key] ?? option.default
        const empty = value => value === '' || value == null
        const update = value => updateOption(option.key, empty(value) ? null : value)
        const save = value => {
          update(value)
          return commitOptions()
        }
        const common = { disabled: disabled.value }
        const display = blankOption.value === option.key ? null : effective
        const input = {
          'onUpdate:value': value => {
            blankOption.value = empty(value) ? option.key : null
            update(value)
          },
          onBlur: () => {
            if (blankOption.value === option.key) blankOption.value = null
            return commitOptions()
          },
          onPressEnter: event => event.target.blur(),
        }
        if (option.field_type === 'bool') {
          return h(antd.Switch, { ...common, checked: effective === true, 'aria-label': option.display, onChange: save })
        }
        if (option.field_type === 'int') {
          return h(antd.InputNumber, {
            ...common,
            ...input,
            class: 'whimbox-full-width',
            value: display ?? null,
          })
        }
        if (option.field_type === 'select' || option.field_type === 'multi_select') {
          const multiple = option.field_type === 'multi_select'
          const selected = multiple ? effective ?? [] : [effective, option.default]
          const choices = [...new Set([...option.options, ...selected.filter(value => value != null)])]
          return h(antd.Select, {
            ...common,
            class: 'whimbox-full-width',
            size: 'large',
            mode: multiple ? 'multiple' : undefined,
            allowClear: !multiple,
            showSearch: !multiple && option.options.length > 8,
            optionFilterProp: 'label',
            listHeight: controls.DEFAULT_DROPDOWN_LIST_HEIGHT,
            getPopupContainer: controls.resolvePluginPopupContainer,
            placeholder: t(multiple ? 'panel.tasks.multiSelect' : 'panel.tasks.select'),
            value: multiple ? selected : effective ?? undefined,
            options: choices.map(value => ({ label: value, value })),
            onChange: value => {
              if (multiple) {
                const next = new Set(Array.isArray(value) ? value : [])
                const retained = selected.filter(item => next.delete(item))
                return save([...retained, ...next])
              }
              return save(value)
            },
          })
        }
        return h(antd.Input, {
          ...common,
          ...input,
          class: 'whimbox-task-input',
          size: 'large',
          placeholder: t('panel.tasks.text'),
          value: display ?? '',
        })
      }

      function renderOption(option) {
        return h(antd.FormItem, {
          key: option.key,
          class: ['whimbox-option-tile', `whimbox-option-tile--${option.field_type}`],
        }, {
          label: () => h('span', { class: 'whimbox-option-label', title: option.display }, option.display),
          default: () => renderOptionControl(option),
        })
      }

      function renderTaskRow(label, checked, onChange, siblings = []) {
        return [
          h('span', { class: 'whimbox-task-toggle' }, [
            h(antd.Switch, { checked, disabled: disabled.value, 'aria-label': label, onChange }),
          ]),
          ...siblings,
          h('span', { class: 'whimbox-step-name', title: label }, label),
        ]
      }

      const tag = (text, color = 'default') =>
        h(antd.Tag, { color, class: 'whimbox-version-tag' }, { default: () => text })
      const section = (title, children, suffix = null) =>
        h('section', { class: 'whimbox-task-section' }, [
          h('div', { class: 'whimbox-task-header' }, [h('h3', null, [title, suffix])]),
          ...children,
        ])
      const empty = key =>
        h(ui.NoData, { description: t(key), class: 'whimbox-task-empty' })
      const alert = (type, message) =>
        h(antd.Alert, { type, showIcon: true, message, class: 'whimbox-task-alert' })
      const fieldError = (group, field) => {
        const message = panel.fieldErrors.value?.[`${group}.${field}`]
        return message ? alert('error', message) : null
      }

      function renderFlow(cat) {
        const steps = cat?.steps || []
        return section(
          t('panel.tasks.title'),
          cat ? [
            h('div', { class: 'whimbox-config-pane' }, [
              h('div', { class: 'whimbox-pane-header' }, [
                h('span', { class: 'whimbox-pane-title' }, t('panel.tasks.flowNodes')),
                tag(steps.length),
              ]),
              steps.length ? h('ol', { class: 'whimbox-step-list', role: 'list' }, steps.map((step, index) => {
                const checked = stepsEnabled.value[step.key] ?? true
                const number = h('span', { class: 'whimbox-step-index' }, String(index + 1))
                return h('li', { key: step.key, class: ['whimbox-step-row', { 'is-off': !checked }] },
                  renderTaskRow(step.display, checked, value => saveStep(step.key, value), [number]))
              })) : empty('panel.tasks.stepsEmpty'),
            ]),
            h(antd.TypographyText, { type: 'secondary', class: 'whimbox-task-hint' }, {
              default: () => t('panel.tasks.stepHint'),
            }),
            fieldError('Task', 'Tasks'),
          ] : [],
          cat?.upstream_version ? tag(`v${cat.upstream_version}`, 'blue') : null
        )
      }

      function renderOptions(cat) {
        const options = cat?.options || []
        return section(t('panel.tasks.options'), cat ? [
          h('div', { class: 'whimbox-config-pane whimbox-config-pane--options' }, [
            options.length
              ? h('div', { class: 'whimbox-option-groups' }, [...groupOptions(options)].map(([key, items]) =>
                  h('div', { key, class: 'whimbox-option-row' }, items.map(renderOption))
                ))
              : empty('panel.tasks.optionsEmpty'),
          ]),
          handoffFailed.value ? h(antd.Alert, {
            type: 'warning',
            showIcon: true,
            message: t('panel.tasks.unstagedOptions'),
          }, {
            action: () => h(antd.Button, { size: 'small', disabled: disabled.value, onClick: commitOptions },
              { default: () => t('panel.tasks.retrySave') }),
          }) : null,
          fieldError('Task', 'Options'),
        ] : [], cat ? tag(options.length) : null)
      }

      return () => {
        const cat = parseJson(task.value.Catalog, null)
        const ready = cat && cat.error === undefined ? cat : null
        const notice = ready ? null : alert('warning', cat?.error || t('panel.tasks.catalogFailed'))
        return h(antd.Form, { layout: 'vertical', class: 'whimbox-tasks-panel' }, {
          default: () => [
            notice,
            h(antd.Row, { gutter: 24, class: 'whimbox-task-columns' }, {
              default: () => [
                h(antd.Col, { xs: 24, lg: 10, class: 'whimbox-task-flow' }, {
                  default: () => [h(blocks.DeclarativeGroup, { panel, groups: ['OneDragon'] }), renderFlow(ready)],
                }),
                h(antd.Col, { xs: 24, lg: 14 }, { default: () => renderOptions(ready) }),
              ],
            }),
          ],
        })
      }
    },
  })
})()
