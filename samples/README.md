# LightMark 阅读器 · 排版样张

这是一份用于验证渲染效果的样张文档。它覆盖了提示词要求的全部 Markdown 语法，**粗体**、*斜体*、~~删除线~~、`行内代码`，以及[外部链接](https://developer.huawei.com/consumer/cn/)。

## 标题层级

### 三级标题

#### 四级标题

##### 五级标题

###### 六级标题

正文行宽被限制在 65–72 字符之间，行高 1.78，段落间距大于行距。中文与英文混排时，HarmonyOS Sans SC / PingFang SC 与 Inter 搭配，中文字号不会显得过小。This paragraph mixes English and 中文 to check baseline alignment and letter spacing in a long line of running text.

## 列表

- 无序列表项一
- 无序列表项二
  - 嵌套项 A
  - 嵌套项 B

1. 有序列表第一项
2. 有序列表第二项
3. 有序列表第三项

任务列表：

- [x] 已完成的任务
- [ ] 待办任务
- [ ] 另一项待办

## 引用

> 阅读是一件安静的事。
>
> —— 排版样张

## 代码

```js
// 围栏代码块带语言标识与一键复制
import { readFile } from 'node:fs/promises';

export async function load(path) {
  const text = await readFile(path, 'utf8');
  return text.replace(/^\uFEFF/, '');
}
```

```python
def measure(text: str) -> int:
    """统计非空白字符数。"""
    return len("".join(text.split()))
```

```
无语言标识的代码块
```

## 表格

| 语法 | 支持情况 | 备注 |
| --- | --- | --- |
| 标题 | 已实现 | 悬停显示锚点 |
| 表格 | 已实现 | 无竖线、无斑马纹 |
| 任务列表 | 已实现 | 只读 |

## 分割线

---

## 图片

![本地图片（lmv-img 协议）](assets/sample.png)

![缺失图片占位](assets/not-exist.png)

## 链接与安全

- [安全外链（在系统浏览器打开）](https://example.com/)
- [文档内锚点](#列表)
- [相对路径文档](./README.md)
