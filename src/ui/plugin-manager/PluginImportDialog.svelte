<script lang="ts">
  /**
   * PluginImportDialog — 导入插件的**风险确认**。
   *
   * 单独一个组件是因为它有两个入口（插件面板的「导入」按钮、缺失提示条的
   * 「导入插件…」按钮），而这段话**必须一字不差地出现在两处**：它是
   * 「插件会执行任意代码」这个安全模型唯一的告知点，各写一遍必然漂。
   *
   * 文案在 `pl.risk.*`。**别弱化它** —— 没有沙箱是用户明确选定的模型，
   * 代价就是这一段必须说清楚。
   */
  import ConfirmDialog from '../ConfirmDialog.svelte';
  import { tr } from '../../i18n/index.svelte';
  import { confirmImport, type PickedPlugin } from '../plugin-actions';

  interface Props {
    pick: PickedPlugin;
    /** 确认或取消之后都调（调用方据此收起）。 */
    ondone: () => void;
  }
  const { pick, ondone }: Props = $props();

  /**
   * **在初始化时就把清单取出来。**
   *
   * Svelte 5 的 props 不是快照，是父组件状态的 getter
   * （`get pick() { return $.get(pending) }`）。而两个调用点的 `ondone` 干的
   * 恰恰是把那个 `pending` 清成 null —— 于是：
   *
   *   ondone();              // pending = null
   *   confirmImport(pick);   // 读到的 pick 是 null → pick.name 抛
   *                          // TypeError: Cannot read properties of null
   *
   * 症状是「用面板的导入按钮一定失败，而把同一个文件拷进 plugins/ 却正常
   * 加载」（后者根本不经过这个组件）。所以值必须在 `ondone` 之前就固定下来，
   * 模板里的 `pick.name` 同理（清空后子组件还会再渲一次）。
   */
  // 固化初始值**正是目的**，不是漏了响应式。
  // svelte-ignore state_referenced_locally
  const source: PickedPlugin = pick;

  async function onConfirm(): Promise<void> {
    // 先收起再导入：导入是异步的（可能几百毫秒），弹窗留在屏幕上会让人
    // 以为没点上而再点一次。
    ondone();
    await confirmImport(source);
  }
</script>

<ConfirmDialog
  title={tr('pl.risk.title')}
  message={`${tr('pl.risk.body')}\n\n${tr('pl.risk.file', { name: source.name })}`}
  confirmLabel={tr('pl.risk.ok')}
  cancelLabel={tr('pl.risk.cancel')}
  testid="plugin-risk"
  onconfirm={() => void onConfirm()}
  oncancel={ondone}
/>
