var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const BasicInfo = (function () {
    const { vue, antd, blocks } = globalThis.__AUTO_MAS_HOST__
    const blockProps = blocks?.BasicInfoBlock?.props
    // 账号标题和只读标签一同加入宿主的基本信息块。
    const supportsBasicInfo = Array.isArray(blockProps)
      ? blockProps.includes('heading')
      : Object.hasOwn(blockProps ?? {}, 'heading')
    if (!blocks?.DeclarativeGroup) return null

    const { computed, defineComponent, h } = vue
    const scriptHooks = new Set([
      'IfScriptBeforeTask',
      'ScriptBeforeTask',
      'IfScriptAfterTask',
      'ScriptAfterTask',
    ])

    return defineComponent({
      name: 'WhimboxBasicInfoPanel',
      props: { panel: { type: Object, required: true } },
      setup({ panel }) {
        const infoPanel = {
          ...panel,
          groups: computed(() =>
            panel.groups.value.map(group => {
              if (group.name !== 'Info') return group
              return {
                ...group,
                // 宿主在通知前独立渲染脚本钩子，旧版声明式表单无需重复展示。
                hints: group.hints.filter(hint => {
                  if (hint.field === 'IfQuickConfig' && panel.values.value.Info?.Base !== 'native') {
                    return false
                  }
                  return !scriptHooks.has(hint.field)
                }),
              }
            })
          ),
        }
        const renderInfo = () => h(blocks.DeclarativeGroup, { panel: infoPanel, groups: ['Info'] })
        if (!supportsBasicInfo || !blocks.ConfigSourceBlock) return renderInfo

        const sourceOptions = computed(() => [
          { value: 'shared', icon: 'database', summary: panel.t('panel.source.accountSummary') },
          { value: 'independent', icon: 'file', summary: panel.t('panel.source.accountSummary') },
          { value: 'native', icon: 'setting' },
        ].map(option => ({
          ...option,
          title: panel.t(`Info.Base.options.${option.value}`),
          description: panel.t(`panel.source.${option.value}`),
        })))
        const extraFields = computed(() => [
          { field: 'Tag', type: 'tag', hint: panel.t('Info.Tag.tip'), grid: { xs: 8, md: 8 } },
        ])

        return () =>
          h('div', { class: 'whimbox-basic-info' }, [
            h(blocks.BasicInfoBlock, { panel, extraFields: extraFields.value }, {
              default: () => h(antd.Row, { gutter: 24 }, {
                default: () => h(antd.Col, { span: 24 }, {
                  default: () => h(blocks.ConfigSourceBlock, {
                    panel: infoPanel,
                    baseBinding: { group: 'Info', field: 'Base' },
                    quickConfigBinding: { group: 'Info', field: 'IfQuickConfig' },
                    options: sourceOptions.value,
                    alertMessage: panel.t('Info.Base.tip'),
                    showActions: false,
                    showQuickConfig: panel.values.value.Info?.Base === 'native',
                    embedded: true,
                  }),
                }),
              }),
            }),
          ])
      },
    })
  })()

  const Tasks = (function () {
    const { vue, antd, ui, icons, controls } = globalThis.__AUTO_MAS_HOST__
    const { defineComponent, h, ref, shallowReactive, computed } = vue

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
      props: { panel: { type: Object, required: true }, drafts: { type: Object, required: true } },
      setup({ panel, drafts }) {
        const t = panel.t
        const pending = shallowReactive({ Tasks: null, Options: null })
        const failure = ref(undefined)

        const disabled = computed(() =>
          panel.locked.value || panel.busy.value || pending.Tasks !== null || pending.Options !== null
        )
        const taskValues = computed(() => panel.values.value.Task || {})
        const catalog = computed(() => parseJson(taskValues.value.Catalog, null))
        const overrides = computed(() => ({
          Tasks: pending.Tasks ?? parseJson(taskValues.value.Tasks, {}),
          Options: pending.Options ?? parseJson(taskValues.value.Options, {}),
        }))
        const runAll = computed(() => panel.values.value.OneDragon?.IfRunAllAccounts === true)

        async function saveField(group, field, value) {
          if (panel.locked.value) return false
          try {
            const result = await panel.saveConfig([{ group, field, value }], 'commit')
            failure.value = result.ok ? undefined : result.message
            return result.ok
          } catch (error) {
            failure.value = error.message
            return false
          }
        }

        async function saveOverride(field, key, value) {
          if (disabled.value) return false
          const next = { ...overrides.value[field], [key]: value }
          if (value === null) delete next[key]
          // 回读完成后才能基于最新的覆盖项继续编辑。
          pending[field] = next
          try {
            return await saveField('Task', field, JSON.stringify(next))
          } finally {
            pending[field] = null
          }
        }

        function renderOptionControl(option) {
          const effective = overrides.value.Options[option.key] ?? option.default
          const save = value => saveOverride('Options', option.key, value)
          const common = { disabled: disabled.value }
          if (option.field_type === 'bool') {
            return h(antd.Switch, { ...common, checked: effective === true, 'aria-label': option.display, onChange: save })
          }
          if (option.field_type === 'int') {
            return h(antd.InputNumber, {
              ...common,
              ...drafts.bind(`Task.Options.${option.key}`, effective ?? null, value =>
                save(value === '' ? null : value ?? null)),
              class: 'whimbox-full-width',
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
            ...drafts.bind(`Task.Options.${option.key}`, effective ?? '', value =>
              save(value === '' ? null : value)),
            class: 'whimbox-task-input',
            size: 'large',
            placeholder: t('panel.tasks.text'),
          })
        }

        function renderOption(option) {
          return h(antd.FormItem, {
            key: option.key,
            help: drafts.help(`Task.Options.${option.key}`),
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
              ...renderTaskRow(label, runAll.value, value => void saveField('OneDragon', 'IfRunAllAccounts', value)),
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
                  const checked = overrides.value.Tasks[step.key] ?? true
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

  const { vue, antd, ui, blocks } = globalThis.__AUTO_MAS_HOST__
  const { defineComponent, h, shallowReactive } = vue

  function useInputDrafts(panel) {
    const edits = shallowReactive(new Map())
    const saving = new Set()

    panel.registerBeforeLeave?.(async ({ confirm }) => {
      if (edits.size === 0) return true
      const { confirmed } = await confirm({
        message: panel.t('panel.account.discardInputs'),
        confirmText: panel.t('panel.account.discardChanges'),
        danger: true,
      })
      return confirmed
    })

    return {
      help(key) {
        if (edits.get(key)?.retry) return panel.t('panel.account.retryInput')
      },
      bind(key, saved, commit) {
        const edit = edits.get(key)
        return {
          value: edit ? edit.value : saved,
          'onUpdate:value': value => {
            if (value === saved && !saving.has(key)) edits.delete(key)
            else edits.set(key, { value })
          },
          async onBlur() {
            const current = edits.get(key)
            if (!current || saving.has(key)) return
            if (current.value === saved) {
              edits.delete(key)
              return
            }
            saving.add(key)
            try {
              const accepted = await commit(current.value)
              // 回读和保存失败都不能覆盖输入，较新的编辑也不能被较早的保存清掉。
              if (edits.get(key) !== current) return
              if (accepted) edits.delete(key)
              else edits.set(key, { ...current, retry: true })
            } finally {
              saving.delete(key)
            }
          },
          onPressEnter: event => event.target.blur(),
        }
      },
    }
  }

  const channels = [
    ['Enabled', 'enabled'],
    ['IfSendStatistic', 'statistics'],
    ['IfSendMail', 'mail'],
    ['IfServerChan', 'serverChan'],
  ]

  const NotificationSettings = defineComponent({
    name: 'WhimboxNotificationSettings',
    props: { panel: { type: Object, required: true }, drafts: { type: Object, required: true } },
    setup({ panel, drafts }) {
      const t = key => panel.t(`panel.account.${key}`)
      const values = () => panel.values.value.Notify || {}
      const disabled = () => panel.locked.value || panel.busy.value

      async function save(field, value) {
        if (disabled()) return false
        try {
          const result = await panel.saveConfig([{ group: 'Notify', field, value }], 'commit')
          if (!result.ok) panel.notify('error', result.message || t('saveFailed'))
          return result.ok
        } catch (error) {
          panel.notify('error', error.message || t('saveFailed'))
          return false
        }
      }

      function renderInput(field) {
        const isMail = field === 'IfSendMail'
        const target = isMail ? 'ToAddress' : 'ServerChanKey'
        const key = `Notify.${target}`
        if (!values()[field]) return null
        return h('div', { class: 'whimbox-notify-channel-config' }, [
          h(antd.FormItem, { label: t(isMail ? 'recipient' : 'serverChan'), help: drafts.help(key) }, {
            default: () => h(isMail ? antd.Input : antd.InputPassword, {
              ...drafts.bind(key, values()[target] ?? '', value =>
                values().Enabled && values()[field] && save(target, value)),
              type: isMail ? 'email' : undefined,
              inputmode: isMail ? 'email' : undefined,
              autocomplete: isMail ? 'email' : 'off',
              size: 'large',
              placeholder: t(isMail ? 'recipientPlaceholder' : 'serverChanPlaceholder'),
              disabled: disabled() || !values().Enabled,
            }),
          }),
        ])
      }

      return () => h(ui.SectionCard, { variant: 'plain', title: t('notifications') }, {
        default: () => h(antd.Form, { layout: 'vertical', class: 'whimbox-notify-channel-list' }, {
          default: () => channels.map(([field, label]) =>
            h('div', { key: field, class: 'whimbox-notify-channel' }, [
              h('div', { class: 'whimbox-notify-channel-header' }, [
                h('span', { class: 'whimbox-notify-channel-name' }, t(label)),
                h(antd.Switch, {
                  'aria-label': t(label),
                  checked: values()[field] === true,
                  disabled: disabled() || (field !== 'Enabled' && !values().Enabled),
                  onChange: value => void save(field, value),
                }),
              ]),
              field === 'IfSendMail' || field === 'IfServerChan' ? renderInput(field) : null,
            ])
          ),
        }),
      })
    },
  })

  return defineComponent({
    name: 'WhimboxAccountSettings',
    props: { panel: { type: Object, required: true } },
    setup({ panel }) {
      const drafts = useInputDrafts(panel)
      return () =>
        h('div', { class: 'whimbox-account-settings' }, [
          !panel.nativeSessionActive.value
            ? h(antd.Button, {
                disabled: panel.locked.value || panel.busy.value,
                loading: panel.nativeSessionLoading.value,
                onClick: () => panel.startNativeSession(),
              }, { default: () => panel.t('panel.account.openNative') })
            : null,
          h(BasicInfo, { panel }),
          h(Tasks, { panel, drafts }),
          h(blocks.ScriptHooksBlock, { panel }),
          h(NotificationSettings, { panel, drafts }),
        ])
    },
  })
})()
