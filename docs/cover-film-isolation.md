# 封面与成片隔离

把封面放进 `src/covers/`，封面合成名以 `cover` 开头。成片的依赖图保持稳定，修改封面时可以继续复用成片的分段缓存。

## 合成入口

在模板的 `src/comps.ts` 中保留成片的静态导入，仅在选择封面时加载封面模块。

```ts
export async function loadComposition(id: string): Promise<Composition | undefined> {
    if (id.startsWith('cover')) {
        const { COVERS } = await import('./covers');
        return COVERS[id];
    }
    return COMPS[id];
}
```

在 `src/covers/index.tsx` 导出 `COVERS`。封面模块顶层只声明组件、常量和函数。把图片解码、字体加载和其他异步初始化放在对应合成的 `prepare()` 中，运行库会在画首帧前等待它完成。

```tsx
import type { Composition } from 'video-kit/runtime';
function Cover() { return <div>Example</div>; }
export const COVERS: Record<string, Composition> = {
    coverWide: {
        component: Cover, duration: 1, width: 1920, height: 1080,
        prepare: async () => { await document.fonts.ready; }
    }
};
```

## 检查依赖

1. 在成片页面的网络请求中查找 covers。检查静态导入、汇总导出和 CSS 引用。封面可以使用共用组件，成片只引用共用模块。
2. 若字体脚本读源码收集字符，给 glob 加排除项。例如在 `src/fx/fonts.ts` 里使用 `import.meta.glob(['../**/*.tsx', '!../covers/**'], { query: '?raw', eager: true })`。检查其他 eager 导入和显式 watch 配置。
3. 分别运行 `vk stills 0 --query comp=film` 与 `vk stills 0 --query comp=coverWide --full`。单独修改封面，确认成片仍能加载且画面不变。

[冻结快照](design-notes.md) 在渲染开始时固定工程内的源码。目录外依赖和链接目标仍可能变化。导出过程中也要保持共享依赖稳定。
