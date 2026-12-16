var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const { vue, antd, ui, blocks, icons, controls, host } = globalThis.__AUTO_MAS_HOST__
  const { computed, defineComponent, h, nextTick, reactive, ref } = vue
  const runLimits = [
    ['ProxyTimesLimit', 'daily'],
    ['RunTimesLimit', 'retry'],
    ['RunTimeLimit', 'timeout'],
  ]

  return defineComponent({
    name: 'WhimboxScriptSettings',
    props: { panel: { type: Object, required: true } },
    setup(props) {
      const panel = host?.usePanel?.(props.panel, { checkpoint: true }) ?? props.panel
      const t = key => panel.t(`panel.script.${key}`)
      const edits = reactive({})
      const errors = reactive({})
      const manualPath = ref(null)
      const manualInput = ref(null)
      const disabled = computed(() => panel.locked.value || panel.busy.value)
      const read = (group, field) => panel.values.value[group]?.[field]
      let pathToCheck

      function draftValue(group, field) {
        const key = `${group}.${field}`
        return Object.hasOwn(edits, key) ? edits[key] : read(group, field)
      }

      function editValue(group, field, value) {
        if (panel.editPhase) return save(group, field, value)
        edits[`${group}.${field}`] = value
        delete errors[`${group}.${field}`]
      }

      async function save(group, field, value = draftValue(group, field)) {
        const key = `${group}.${field}`
        if (disabled.value) return false
        const previous = read(group, field)
        if (value === previous && !panel.fieldErrors.value?.[key] && !errors[key]) {
          delete edits[key]
          return true
        }
        if (!panel.editPhase && group === 'Info' && field === 'Name' && !value?.trim()) {
          errors[key] = t('namePlaceholder')
          return false
        }
        const pending = edits[key]
        if (panel.editPhase && key === 'Info.RootPath') pathToCheck = value
        try {
          const result = await panel.saveConfig([{ group, field, value }], panel.editPhase ?? 'commit')
          if (result.ok) {
            if (edits[key] === pending) delete edits[key]
            delete errors[key]
            return true
          }
          if (!panel.editPhase && field === 'RootPath' && read(group, field) === value) {
            await panel.saveConfig([{ group, field, value: previous }], 'draft')
          }
          errors[key] = result.fieldErrors?.[key] || result.message || t('saveFailed')
        } catch (error) {
          errors[key] = error.message || t('saveFailed')
        }
        return false
      }

      async function pickPath() {
        if (disabled.value) return
        try {
          const picked = await panel.pickPath({
            mode: 'folder',
            defaultPath: read('Info', 'RootPath') || undefined,
          })
          if (picked.code === 'unavailable') {
            manualPath.value = read('Info', 'RootPath') || ''
            await nextTick()
            manualInput.value?.focus()
          } else if (picked.path) {
            if (panel.editPhase || await validPath(picked.path)) await save('Info', 'RootPath', picked.path)
          }
        } catch (error) {
          errors['Info.RootPath'] = error.message || t('saveFailed')
        }
      }

      async function validPath(path) {
        if (!path?.trim()) {
          errors['Info.RootPath'] = t('pathPlaceholder')
          return false
        }
        try {
          const result = await panel.request('POST', '/whimbox/validate-install-path', {
            scriptId: panel.target.scriptId,
            path,
          })
          if (!result.ok || result.data?.code !== 200) {
            errors['Info.RootPath'] = result.data?.message || t('saveFailed')
            return false
          }
          delete errors['Info.RootPath']
          return true
        } catch (error) {
          errors['Info.RootPath'] = error.message || t('saveFailed')
          return false
        }
      }

      async function saveManualPath() {
        if (manualPath.value === null) return
        if (panel.editPhase) {
          if (await panel.checkpoint()) manualPath.value = null
          return
        }
        const path = manualPath.value.trim()
        if (await validPath(path) && await save('Info', 'RootPath', path)) manualPath.value = null
      }

      if (panel.editPhase) {
        // 手输和选择目录都只改草稿。提交前再检查，避免旧目录失效时挡住无关编辑。
        panel.registerBeforeLeave(async ({ signal }) => {
          if (!read('Info', 'Name')?.trim()) return false
          const path = read('Info', 'RootPath')
          if (pathToCheck === undefined || path !== pathToCheck) return true
          const trimmed = path.trim()
          if (!(await validPath(trimmed)) || signal.aborted || read('Info', 'RootPath') !== path) return false
          if (trimmed !== path && !(await save('Info', 'RootPath', trimmed))) return false
          pathToCheck = undefined
          return true
        }, { checkpoint: true })
        vue.watch(() => read('Info', 'RootPath'), () => { delete errors['Info.RootPath'] })
      }

      const fieldLabel = (text, hint) => h(ui.FieldLabelWithHint, { text, hint, variant: 'form' })
      const column = (span, render) => h(antd.Col, { span }, { default: render })
      const row = render => h(antd.Row, { gutter: 24 }, { default: render })
      const section = (title, render) =>
        h(ui.SectionCard, { variant: 'plain', title: t(title) }, { default: render })

      function item(group, field, label, control, required = false) {
        const key = `${group}.${field}`
        const emptyName = panel.editPhase && key === 'Info.Name' && !read(group, field)?.trim()
        const error = emptyName ? t('namePlaceholder') : errors[key] || panel.fieldErrors.value?.[key]
        return h(antd.FormItem, {
          required,
          validateStatus: error ? 'error' : undefined,
          help: error,
        }, {
          label: () => label,
          default: () => control,
        })
      }

      function renderPath() {
        const placeholder = t('pathPlaceholder')
        const pickLabel = t('pickDirectory')
        const path = read('Info', 'RootPath') || ''
        if (manualPath.value === null) {
          return h(ui.PathPickerField, {
            modelValue: path,
            mode: 'folder',
            placeholder,
            pickLabel,
            disabled: disabled.value,
            onPick: pickPath,
          })
        }
        return h(antd.Space.Compact, { block: true, size: 'large' }, {
          default: () => [
            h(antd.Input, {
              ref: manualInput,
              value: panel.editPhase ? path : manualPath.value,
              size: 'large',
              placeholder,
              disabled: disabled.value,
              'onUpdate:value': value => {
                if (panel.editPhase) return save('Info', 'RootPath', value)
                manualPath.value = value
              },
              onPressEnter: saveManualPath,
            }),
            h(antd.Button, { size: 'large', disabled: disabled.value, onClick: saveManualPath }, {
              default: () => t('savePath'),
            }),
          ],
        })
      }

      function renderBasic() {
        return section('basicInfo', () => row(() => [
          column(8, () => item('Info', 'Name', fieldLabel(t('name'), t('nameHint')), h(antd.Input, {
            size: 'large',
            placeholder: t('namePlaceholder'),
            value: draftValue('Info', 'Name'),
            disabled: disabled.value,
            'onUpdate:value': value => editValue('Info', 'Name', value),
            onBlur: () => !panel.editPhase && save('Info', 'Name'),
          }), true)),
          column(16, () => item('Info', 'RootPath', fieldLabel(t('path'), t('pathHint')), renderPath(), true)),
        ]))
      }

      function runNumber(field, min, label, hardTimeout = false) {
        return item('Run', field, label, h(antd.InputNumber, {
          size: 'large',
          class: 'whimbox-script-full-width',
          min,
          max: 9999,
          precision: hardTimeout ? 0 : undefined,
          value: draftValue('Run', field),
          disabled: disabled.value,
          'onUpdate:value': value => {
            // 清空总时限时仍在失焦后恢复上次有效值，不把空值交给后端转成 1 分钟。
            if (panel.editPhase && hardTimeout && value == null) {
              edits['Run.HardTimeLimit'] = null
              return
            }
            return editValue('Run', field, value)
          },
          onBlur: () => {
            if (panel.editPhase) {
              delete edits[`Run.${field}`]
              return
            }
            const value = draftValue('Run', field)
            void save('Run', field, hardTimeout && value == null ? read('Run', field) : value)
          },
        }))
      }

      function renderRun() {
        return section('run', () => [
          row(() => column(8, () => runNumber('HardTimeLimit', 1, h(antd.Space, { size: 'small' }, {
            default: () => [
              t('hardTimeout'),
              h(antd.Tooltip, { title: t('hardTimeoutHint') }, {
                default: () => h(icons.QuestionCircleOutlined),
              }),
            ],
          }), true))),
          row(() => [
            ...runLimits.map(([field, key]) => column(6, () =>
              runNumber(field, key === 'daily' ? 0 : 1, fieldLabel(t(key), t(`${key}Hint`)))
            )),
            column(6, () => item('Run', 'UseAdmin', fieldLabel(t('admin'), t('adminHint')), h(antd.Select, {
              class: 'whimbox-script-full-width',
              size: 'large',
              value: read('Run', 'UseAdmin'),
              disabled: disabled.value,
              listHeight: controls.DEFAULT_DROPDOWN_LIST_HEIGHT,
              getPopupContainer: controls.resolvePluginPopupContainer,
              options: [{ label: t('yes'), value: true }, { label: t('no'), value: false }],
              onChange: value => void save('Run', 'UseAdmin', value),
            }))),
          ]),
        ])
      }

      function renderUpdate() {
        return section('update', () => item(
          'Update', 'TakeoverEnabled', fieldLabel(t('updateBeforeRun'), t('updateBeforeRunHint')),
          h(antd.Switch, {
            'aria-label': t('updateBeforeRun'),
            checked: read('Update', 'TakeoverEnabled'),
            disabled: disabled.value,
            onChange: value => void save('Update', 'TakeoverEnabled', value),
          })
        ))
      }

      const tag = (color, text) =>
        h(antd.Tag, { color, class: 'whimbox-script-tag' }, { default: () => text })

      return () => {
        const version = read('Info', 'UpstreamVersion')
        return h('div', { class: 'whimbox-script-settings' }, [
          h(blocks.GameBindingBlock, { panel }),
          h(antd.Card, { title: t('title'), class: 'whimbox-script-card' }, {
            extra: () => h(antd.Space, { size: 8 }, {
              default: () => [version ? tag('blue', `v${version}`) : null, tag('pink', 'Whimbox')],
            }),
            default: () => h(antd.Form, { layout: 'vertical' }, {
              default: () => [renderBasic(), renderRun(), renderUpdate()],
            }),
          }),
        ])
      }
    },
  })
})()
