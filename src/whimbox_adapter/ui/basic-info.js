var __AUTO_MAS_PLUGIN_MODULE__ = (function () {
  const { vue, antd, blocks, host } = globalThis.__AUTO_MAS_HOST__
  const blockProps = blocks?.BasicInfoBlock?.props
  // 旧版宿主缺少基本信息块时使用动态表单。
  const supportsBasicInfo = Array.isArray(blockProps)
    ? blockProps.includes('heading')
    : Object.hasOwn(blockProps ?? {}, 'heading')
  if (!blocks?.DeclarativeGroup) return null

  const { computed, defineComponent, h } = vue
  const scriptHooks = new Set([
    'if_script_before_task',
    'script_before_task',
    'if_script_after_task',
    'script_after_task',
  ])

  return defineComponent({
    name: 'WhimboxBasicInfoPanel',
    props: { panel: { type: Object, required: true } },
    setup(props) {
      const panel = host?.usePanel?.(props.panel, { checkpoint: true }) ?? props.panel
      const infoPanel = {
        ...panel,
        groups: computed(() =>
          panel.groups.value.map(group => {
            if (group.name !== 'info') return group
            return {
              ...group,
              // 宿主在通知前独立渲染脚本钩子，旧版声明式表单无需重复展示。
              hints: group.hints.filter(hint => {
                if (hint.field === 'if_quick_config' && panel.values.value.info?.mode !== 'native') {
                  return false
                }
                return !scriptHooks.has(hint.field)
              }),
            }
          })
        ),
      }
      const renderInfo = () => h(blocks.DeclarativeGroup, { panel: infoPanel, groups: ['info'] })
      if (!supportsBasicInfo || !blocks.ConfigSourceBlock) return renderInfo

      const sourceOptions = computed(() => [
        { value: 'shared', icon: 'database', summary: panel.t('panel.source.accountSummary') },
        { value: 'independent', icon: 'file', summary: panel.t('panel.source.accountSummary') },
        { value: 'native', icon: 'setting' },
      ].map(option => ({
        ...option,
        title: panel.t(`info.mode.options.${option.value}`),
        description: panel.t(`panel.source.${option.value}`),
      })))
      return () =>
        h('div', { class: 'whimbox-basic-info' }, [
          h(blocks.BasicInfoBlock, { panel }, {
            default: () => h(antd.Row, { gutter: 24 }, {
              default: () => h(antd.Col, { span: 24 }, {
                default: () => h(blocks.ConfigSourceBlock, {
                  panel: infoPanel,
                  baseBinding: { group: 'info', field: 'mode' },
                  quickConfigBinding: { group: 'info', field: 'if_quick_config' },
                  options: sourceOptions.value,
                  alertMessage: panel.t('info.mode.tip'),
                  showQuickConfig: panel.values.value.info?.mode === 'native',
                  embedded: true,
                }),
              }),
            }),
          }),
        ])
    },
  })
})()
