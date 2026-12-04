<div align="center">

<img src="next-rust/desktop/icons/1paper/128x128@2x.png" width="96" height="96" alt="1Paper Logo" />

<h1>1Paper</h1>

<p>
  <strong>本地优先的 CAIE 真题检索、阅读器与合并导出工作台</strong><br />
  <sub>Local-first CAIE Past Paper Browser, Reader &amp; Export Workbench</sub>
</p>

<p>
  <img src="https://img.shields.io/badge/Rust-2021-orange?style=flat-square&logo=rust&logoColor=white" alt="Rust 2021" />
  <img src="https://img.shields.io/badge/Axum-0.8-black?style=flat-square" alt="Axum 0.8" />
  <img src="https://img.shields.io/badge/React-19-4D6BFE?style=flat-square&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.7" />
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/macOS-11%2B-08090C?style=flat-square&logo=apple&logoColor=white" alt="macOS 11+" />
  <img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="License: MIT" />
</p>

<p>
  <a href="#核心功能">核心功能</a> ·
  <a href="#工作流程">工作流程</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#目录结构">目录结构</a> ·
  <a href="#检查与来源基线">检查与来源基线</a>
</p>

</div>

> [!NOTE]
> **1Paper** 是 [C-Paper](https://github.com/yimingwu425/C-Paper) 的私有 Rust + React 续作（原 Swift 仓库保持不变）。当前应用即 **1Paper**，同时支持在应用内显式导入历史 C-Paper 数据。

---

## 核心功能

<table>
  <tr>
    <td width="50%">
      <strong>真题检索与本地资料库</strong><br />
      <sub>检索 FrankCIE 目录或直接导入本地 CAIE PDF 到 Local Library，集中管理试题（QP）与配套文件。</sub>
    </td>
    <td width="50%">
      <strong>内置 Reader 预览</strong><br />
      <sub>在同一阅读工作台内流畅预览试卷正卷及其配套答案、评分标准等 companion 文件。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>MergePrint 有序合并打印</strong><br />
      <sub>在 Downloads 中勾选已保存的原件，按选定顺序合并输出为单个有序 PDF 便于打印装订。</sub>
    </td>
    <td width="50%">
      <strong>导出至 1Question 文件夹</strong><br />
      <sub>导出独立、经过校验的原件文件夹，自动汇报 QP/MS 配对结果与缺失配套卷；可在 Finder 中直接打开并在 1Question 中选取，两端无需互相访问数据库。</sub>
    </td>
  </tr>
</table>

---

## 工作流程

```mermaid
flowchart LR
  S["检索 FrankCIE 目录 / 导入本地 CAIE PDF"] --> L["Local Library & Reader<br/>(预览试卷与配套文件)"]
  L --> D["Downloads<br/>(勾选已保存原件)"]
  D --> M["MergePrint<br/>(合并为单个有序 PDF)"]
  D --> E["导出至 1Question 文件夹<br/>(校验 QP/MS 配对与缺失配套)"]
  E --> Q["在 Finder 打开并交由 1Question 导入"]
```

---

## 快速开始

### 本地 Web 开发预览

```sh
bash next-rust/scripts/run-local.sh
```

- 前端预览地址：`http://127.0.0.1:47832`
- 本地独立开发模式下，核心服务默认绑定端口 `47831`
- 打包后的桌面应用会自动在操作系统分配的回环端口（OS-assigned loopback port）启动独立核心

### macOS 桌面端开发预览

```sh
bash next-rust/scripts/desktop-local.sh
```

---

## 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `next-rust/core` | Rust 本地 API、PDF 处理与持久化核心（`cpaper-core`） |
| `next-rust/web` | React 19 + TypeScript 前端界面与单元测试 |
| `next-rust/desktop` | Tauri 2 macOS 桌面端外壳与图标资源 |
| `next-rust/scripts` | 本地启动、构建、图标校验与离线验证脚本 |

---

## 检查与来源基线

<details>
<summary><strong>检查与离线校验（Checks &amp; Offline Verification）</strong></summary>

请使用仓库提交的锁文件（lockfiles）运行测试与构建检查：

```sh
# Rust 核心测试
cargo test --locked --manifest-path next-rust/core/Cargo.toml

# 前端依赖、测试与构建（构建前自动执行令牌、格式与 Lint 检查）
npm --prefix next-rust/web ci
npm --prefix next-rust/web test
npm --prefix next-rust/web run build
```

在 macOS 上配置好锁定依赖后，可执行完整离线校验：

```sh
bash next-rust/scripts/verify-local.sh
```

- **工具链查找顺序**：本地脚本优先使用 `PATH` 中的 `cargo`，其次查找邻近的 `.toolchain`，最后回退到历史检出目录（可通过环境变量 `REFERENCE` 覆盖）。
- **图标校验**：仅依赖 Python 3。
- **原生桌面校验**：需要安装 macOS 桌面依赖并执行独立的 Mac 验证流程。

</details>

<details>
<summary><strong>来源基线（Verified Source Baseline）</strong></summary>

- 本仓库基于 **2026-11-10** 捕获的最新本地 Rust 重写版本建立，而非早期公开 GitHub 仓库的旧源码。
- 在云端开发前，迁移归档及所含全部 **58 个文件** 均已完成 SHA-256 校验（参见 [`SOURCE_BASELINE.json`](SOURCE_BASELINE.json) 与 [`PRESERVATION_MANIFEST.json`](PRESERVATION_MANIFEST.json)）。
- 个人下载文件、用户历史记录、凭据、截图及构建缓存均已排除在本仓库之外。

</details>

---

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
