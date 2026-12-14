var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const { vue, antd, ui, blocks, icons, controls } = globalThis.__AUTO_MAS_HOST__
  const { computed, defineComponent, h, nextTick, reactive, ref } = vue
  const runLimits = [
    ['ProxyTimesLimit', 'daily'],
    ['RunTimesLimit', 'retry'],
    ['RunTimeLimit', 'timeout'],
  ]

  return defineComponent({
    name: 'WhimboxScriptSettings',
    props: { panel: { type: Object, required: true } },
    setup({ panel }) {
      const t = key => panel.t(`panel.script.${key}`)
      const edits = reactive({})
      const errors = reactive({})
      const manualPath = ref(null)
      const manualInput = ref(null)
      const disabled = computed(() => panel.locked.value || panel.busy.value)
      const read = (group, field) => panel.values.value[group]?.[field]

      function draftValue(group, field) {
        const key = `${group}.${field}`
        return Object.hasOwn(edits, key) ? edits[key] : read(group, field)
      }

      function editValue(group, field, value) {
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
        if (group === 'Info' && field === 'Name' && !value?.trim()) {
          errors[key] = t('namePlaceholder')
          return false
        }
        const pending = edits[key]
        try {
          const result = await panel.saveConfig([{ group, field, value }], 'commit')
          if (result.ok) {
            if (edits[key] === pending) delete edits[key]
            delete errors[key]
            return true
          }
          if (field === 'RootPath' && read(group, field) === value) {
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
            await savePath(picked.path)
          }
        } catch (error) {
          errors['Info.RootPath'] = error.message || t('saveFailed')
        }
      }

      async function savePath(path) {
        try {
          const result = await panel.request('POST', '/whimbox/validate-install-path', {
            scriptId: panel.target.scriptId,
            path,
          })
          if (!result.ok || result.data?.code !== 200) {
            errors['Info.RootPath'] = result.data?.message || t('saveFailed')
            return false
          }
          return await save('Info', 'RootPath', path)
        } catch (error) {
          errors['Info.RootPath'] = error.message || t('saveFailed')
          return false
        }
      }

      async function saveManualPath() {
        if (manualPath.value === null) return
        const value = manualPath.value.trim()
        if (!value) {
          errors['Info.RootPath'] = t('pathPlaceholder')
          return
        }
        if (await savePath(value)) manualPath.value = null
      }

      const fieldLabel = (text, hint) => h(ui.FieldLabelWithHint, { text, hint, variant: 'form' })
      const column = (span, render) => h(antd.Col, { span }, { default: render })
      const row = render => h(antd.Row, { gutter: 24 }, { default: render })
      const section = (title, render) =>
        h(ui.SectionCard, { variant: 'plain', title: t(title) }, { default: render })

      function item(group, field, label, control, required = false) {
        const key = `${group}.${field}`
        const error = errors[key] || panel.fieldErrors.value?.[key]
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
              value: manualPath.value,
              size: 'large',
              placeholder,
              disabled: disabled.value,
              'onUpdate:value': value => { manualPath.value = value },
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
            onBlur: () => void save('Info', 'Name'),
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
          'onUpdate:value': value => editValue('Run', field, value),
          onBlur: () => {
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
