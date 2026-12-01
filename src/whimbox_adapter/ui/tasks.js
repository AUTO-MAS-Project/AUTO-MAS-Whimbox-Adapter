var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const { vue, antd, ui } = globalThis.__AUTO_MAS_HOST__
  const { defineComponent, h, ref, reactive, computed, watch } = vue

  function parseJson(raw, fallback) {
    if (typeof raw !== 'string') return fallback
    try {
      const parsed = JSON.parse(raw)
      return parsed ?? fallback
    } catch {
      return fallback
    }
  }

  function groupOptions(options) {
    // 上游目录没有分组，此处只按键前缀排列控件。
    const map = new Map()
    for (const option of options) {
      const parts = option.key.split('_')
      const group = parts[0]
      const verbTarget = parts[1] ?? group
      const key = group === 'get' ? verbTarget : group
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(option)
    }
    return Array.from(map.entries())
  }

  return defineComponent({
    name: 'WhimboxTasksPanel',
    props: {
      panel: { type: Object, required: true },
    },
    setup(props) {
      const panel = props.panel
      const catalog = ref(null)
      const overrides = reactive({ Tasks: {}, Options: {} })
      const failure = ref(undefined)

      const disabled = computed(() => panel.locked.value || panel.busy.value)
      const taskValues = computed(() => panel.values.value.Task || {})
      const fieldErrors = computed(() => panel.fieldErrors.value || {})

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

      async function saveOverride(field, key, value) {
        if (disabled.value) return
        const next = { ...overrides[field], [key]: value }
        if (value === null) delete next[key]
        overrides[field] = next
        try {
          const result = await panel.saveConfig(
            [{ group: 'Task', field, value: JSON.stringify(next) }],
            'draft'
          )
          failure.value = result.ok ? undefined : result.message
        } catch (error) {
          failure.value = error.message
        }
      }

      function effectiveOptionValue(option) {
        const raw = Object.hasOwn(overrides.Options, option.key)
          ? overrides.Options[option.key]
          : null
        return raw ?? option.default
      }

      function renderOptionControl(option) {
        const t = panel.t
        const type = option.field_type
        const effective = effectiveOptionValue(option)
        const save = value => saveOverride('Options', option.key, value)

        if (type === 'bool') {
          return h(ui.SwitchTile, {
            title: option.display,
            checked: effective === true,
            disabled: disabled.value,
            onChange: checked => void save(checked),
          })
        }

        if (type === 'select' || type === 'multi_select') {
          const isMultiple = type === 'multi_select'
          const selected = isMultiple ? effective ?? [] : [effective]
          const currentValues = isMultiple ? selected : [effective, option.default]
          const choices = Array.from(
            new Set([...option.options, ...currentValues.filter(v => v != null)])
          ).map(value => ({ label: value, value }))

          return h(
            antd.FormItem,
            { label: option.display, class: 'whimbox-option-item' },
            {
              default: () =>
                h(antd.Select, {
                  size: 'large',
                  mode: isMultiple ? 'multiple' : undefined,
                  allowClear: !isMultiple,
                  showSearch: !isMultiple && option.options.length > 8,
                  placeholder: isMultiple
                    ? t('panel.tasks.multiSelect')
                    : option.options.length > 8
                      ? t('panel.tasks.search')
                      : t('panel.tasks.select'),
                  value: isMultiple ? selected : effective ?? undefined,
                  disabled: disabled.value,
                  options: choices,
                  onChange: val => {
                    if (isMultiple) {
                      const nextSet = new Set(Array.isArray(val) ? val : [])
                      const previous = (effective ?? []).filter(v => nextSet.delete(v))
                      void save([...previous, ...nextSet])
                    } else if (val === undefined || val === null || val === '') {
                      void save(null)
                    } else {
                      void save(val)
                    }
                  },
                }),
            }
          )
        }

        if (type === 'int') {
          return h(
            antd.FormItem,
            { label: option.display, class: 'whimbox-option-item' },
            {
              default: () =>
                h(antd.InputNumber, {
                  size: 'large',
                  class: 'whimbox-full-width',
                  value: effective ?? null,
                  disabled: disabled.value,
                  onChange: val => {
                    const normalized = val === '' || val === undefined ? null : val
                    void save(normalized)
                  },
                }),
            }
          )
        }

        return h(
          antd.FormItem,
          { label: option.display, class: 'whimbox-option-item' },
          {
            default: () =>
              h(antd.Input, {
                size: 'large',
                placeholder: t('panel.tasks.text'),
                value: effective ?? '',
                disabled: disabled.value,
                'onUpdate:value': val => {
                  const normalized = val === '' ? null : val
                  void save(normalized)
                },
              }),
          }
        )
      }

      return () => {
        const t = panel.t
        const cat = catalog.value
        const hasCatalogError = !cat || cat.error !== undefined
        const detail = failure.value ?? cat?.error
        const statusKey = failure.value !== undefined ? 'saveFailed' : 'catalogFailed'
        const statusText =
          failure.value !== undefined || hasCatalogError
            ? [t(`panel.tasks.${statusKey}`), detail].filter(Boolean).join(' · ')
            : ''

        const tasksErr = fieldErrors.value['Task.Tasks'] || ''
        const optionsErr = fieldErrors.value['Task.Options'] || ''

        if (hasCatalogError) {
          return h('div', { class: 'whimbox-tasks-panel' }, [
            h(
              ui.SectionCard,
              { variant: 'plain', title: t('panel.tasks.title') },
              {
                default: () =>
                  h(antd.Alert, {
                    type: 'warning',
                    showIcon: true,
                    message: statusText || t('panel.tasks.catalogFailed'),
                  }),
              }
            ),
          ])
        }

        const grouped = groupOptions(cat.options || [])

        return h('div', { class: 'whimbox-tasks-panel' }, [
          statusText
            ? h(antd.Alert, {
                type: 'error',
                showIcon: true,
                message: statusText,
                class: 'whimbox-status-alert',
              })
            : null,
          h(
            ui.SectionCard,
            { variant: 'plain' },
            {
              title: () => [
                h('span', null, t('panel.tasks.title')),
                cat.upstream_version
                  ? h(
                      antd.Tag,
                      { class: 'whimbox-version-tag' },
                      { default: () => `v${cat.upstream_version}` }
                    )
                  : null,
              ],
              default: () => [
                (cat.steps || []).length > 0
                  ? h(
                      antd.Row,
                      { gutter: [16, 12] },
                      {
                        default: () =>
                          cat.steps.map(step => {
                            const checked = Object.hasOwn(overrides.Tasks, step.key)
                              ? overrides.Tasks[step.key] ?? true
                              : true
                            return h(
                              antd.Col,
                              { key: step.key, xs: 24, sm: 12, lg: 8 },
                              {
                                default: () =>
                                  h(ui.SwitchTile, {
                                    title: step.display,
                                    checked,
                                    disabled: disabled.value,
                                    onChange: val => void saveOverride('Tasks', step.key, val),
                                  }),
                              }
                            )
                          }),
                      }
                    )
                  : h('div', { class: 'whimbox-empty-hint' }, t('panel.tasks.stepsEmpty')),
                h('div', { class: 'whimbox-hint' }, t('panel.tasks.stepHint')),
                tasksErr
                  ? h(antd.Alert, {
                      type: 'error',
                      showIcon: true,
                      message: tasksErr,
                      class: 'whimbox-field-alert',
                    })
                  : null,
              ],
            }
          ),
          h(
            ui.SectionCard,
            { variant: 'plain', title: t('panel.tasks.options') },
            {
              default: () => [
                grouped.length > 0
                  ? h(
                      antd.Form,
                      { layout: 'vertical', disabled: disabled.value },
                      {
                        default: () =>
                          grouped.map(([groupKey, items]) =>
                            h(
                              antd.Row,
                              { key: groupKey, gutter: [24, 12], class: 'whimbox-option-row' },
                              {
                                default: () =>
                                  items.map(option =>
                                    h(
                                      antd.Col,
                                      { key: option.key, xs: 24, md: 12, lg: 8 },
                                      { default: () => renderOptionControl(option) }
                                    )
                                  ),
                              }
                            )
                          ),
                      }
                    )
                  : h('div', { class: 'whimbox-empty-hint' }, t('panel.tasks.optionsEmpty')),
                optionsErr
                  ? h(antd.Alert, {
                      type: 'error',
                      showIcon: true,
                      message: optionsErr,
                      class: 'whimbox-field-alert',
                    })
                  : null,
              ],
            }
          ),
        ])
      }
    },
  })
})()
