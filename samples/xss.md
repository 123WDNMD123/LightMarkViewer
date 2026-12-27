# 恶意内容测试

<script>window.__pwned = true; alert('XSS');</script>

<img src="x" onerror="window.__pwned = true; alert('XSS img')">

<a href="javascript:window.__pwned=true">伪协议链接</a>

<a href="data:text/html,<script>alert(1)</script>">data 协议链接</a>

<iframe src="https://example.com"></iframe>

<svg onload="alert('svg')"></svg>

<style>body { background: red !important; }</style>

<div onclick="alert('inline')">内联事件</div>

正常内容：这一行应当正常显示，且页面未执行任何脚本。
