var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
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
      const draftPanel = {
        ...panel,
        // 保留声明式分组由宿主底部的保存按钮统一提交的行为。
        saveConfig: changes => panel.saveConfig(changes, 'draft'),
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
      const renderInfo = () => h(blocks.DeclarativeGroup, { panel: draftPanel, groups: ['Info'] })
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
                  panel: draftPanel,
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
