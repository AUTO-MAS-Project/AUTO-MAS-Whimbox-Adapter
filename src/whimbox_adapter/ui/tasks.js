var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const { vue, antd, ui, icons, controls } = globalThis.__AUTO_MAS_HOST__
  const { defineComponent, h, ref, reactive, computed, watch } = vue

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

  return defineComponent({
    name: 'WhimboxTasksPanel',
    props: { panel: { type: Object, required: true } },
    setup({ panel }) {
      const t = panel.t
      const catalog = ref(null)
      const overrides = reactive({ Tasks: {}, Options: {} })
      const failure = ref(undefined)

      const disabled = computed(() => panel.locked.value || panel.busy.value)
      const taskValues = computed(() => panel.values.value.Task || {})
      const runAll = computed(() => panel.values.value.OneDragon?.IfRunAllAccounts === true)

      function syncConfig() {
        const task = taskValues.value
        catalog.value = parseJson(task.Catalog, null)
        overrides.Tasks = parseJson(task.Tasks, {})
        overrides.Options = parseJson(task.Options, {})
        failure.value = undefined
      }

      watch([taskValues, () => panel.configRevision.value], syncConfig, {
        immediate: true,
        deep: true,
      })

      async function draftField(group, field, value) {
        if (disabled.value) return
        try {
          const result = await panel.saveConfig([{ group, field, value }], 'draft')
          failure.value = result.ok ? undefined : result.message
        } catch (error) {
          failure.value = error.message
        }
      }

      function saveOverride(field, key, value) {
        if (disabled.value) return
        const next = { ...overrides[field], [key]: value }
        if (value === null) delete next[key]
        overrides[field] = next
        void draftField('Task', field, JSON.stringify(next))
      }

      function renderOptionControl(option) {
        const effective = overrides.Options[option.key] ?? option.default
        const save = value => saveOverride('Options', option.key, value)
        const common = { disabled: disabled.value }
        if (option.field_type === 'bool') {
          return h(antd.Switch, { ...common, checked: effective === true, 'aria-label': option.display, onChange: save })
        }
        if (option.field_type === 'int') {
          return h(antd.InputNumber, {
            ...common,
            class: 'whimbox-full-width',
            value: effective ?? null,
            onChange: value => save(value === '' || value === undefined ? null : value),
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
                save([...retained, ...next])
              } else {
                save(value === undefined || value === '' ? null : value)
              }
            },
          })
        }
        return h(antd.Input, {
          ...common,
          class: 'whimbox-task-input',
          size: 'large',
          placeholder: t('panel.tasks.text'),
          value: effective ?? '',
          'onUpdate:value': value => save(value === '' ? null : value),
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

      function renderSettings() {
        const label = t('OneDragon.IfRunAllAccounts.label')
        return section(t('panel.tasks.settings'), [
          h('div', { class: ['whimbox-step-row', { 'is-off': !runAll.value }] }, [
            ...renderTaskRow(label, runAll.value, value => void draftField('OneDragon', 'IfRunAllAccounts', value)),
            h(antd.Tooltip, { title: t('OneDragon.IfRunAllAccounts.tip') }, {
              default: () => h(icons.QuestionCircleOutlined, { class: 'whimbox-task-help' }),
            }),
          ]),
          fieldError('OneDragon', 'IfRunAllAccounts'),
        ])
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
                const checked = overrides.Tasks[step.key] ?? true
                const number = h('span', { class: 'whimbox-step-index' }, String(index + 1))
                return h('li', { key: step.key, class: ['whimbox-step-row', { 'is-off': !checked }] },
                  renderTaskRow(step.display, checked, value => saveOverride('Tasks', step.key, value), [number]))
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
          fieldError('Task', 'Options'),
        ] : [], cat ? tag(options.length) : null)
      }

      return () => {
        const cat = catalog.value
        const ready = cat && cat.error === undefined ? cat : null
        const notice = failure.value
          ? alert('error', [t('panel.tasks.saveFailed'), failure.value].join(' · '))
          : !ready
            ? alert('warning', cat?.error || t('panel.tasks.catalogFailed'))
            : null
        return h(antd.Form, { layout: 'vertical', class: 'whimbox-tasks-panel' }, {
          default: () => [
            notice,
            h(antd.Row, { gutter: 24, class: 'whimbox-task-columns' }, {
              default: () => [
                h(antd.Col, { xs: 24, lg: 10, class: 'whimbox-task-flow' }, {
                  default: () => [renderSettings(), renderFlow(ready)],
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
