"""Single-source-of-truth runtime capability registry for FlowChip Studio agents.

Dynamically introspects the CAD kernel and solver capabilities so agent prompts
stay automatically synchronized as new features are added, while enforcing strict
anti-laziness rules on all supported microfluidic geometry.
"""
from __future__ import annotations

from typing import Any


def detect_capabilities() -> dict[str, Any]:
    """Introspect live engine capabilities from the CAD kernel and COMSOL solver."""
    from engineering.cad.kernel import ChipBuilder

    has_dim_annotations = hasattr(ChipBuilder, "annotate_dim") and hasattr(ChipBuilder, "annotate_angle")
    has_multilayer = hasattr(ChipBuilder, "layer") and hasattr(ChipBuilder, "via")
    has_alignment = hasattr(ChipBuilder, "alignment_marks")

    unsupported_drawing: list[str] = [
        "图内独立局部放大详图子图",
        "大段文字参数说明图注框",
        "SVG 直接导出（支持 DXF 与 3D STEP/FCStd）",
    ]
    if not has_dim_annotations:
        unsupported_drawing.insert(0, "图内工程尺寸标注线与角度弧")

    unsupported_physics: list[str] = [
        "多相流/液滴生成仿真",
        "电泳/介电泳仿真",
        "传热/化学反应扩散仿真",
        "多孔膜跨膜耦合仿真",
        "流固耦合仿真",
    ]

    return {
        "dim_annotations": has_dim_annotations,
        "multilayer": has_multilayer,
        "alignment_marks": has_alignment,
        "unsupported_drawing": unsupported_drawing,
        "unsupported_physics": unsupported_physics,
    }


def capability_boundaries(role: str = "main") -> str:
    """Render concise, role-specific runtime capability boundaries for prompt injection."""
    caps = detect_capabilities()
    unsup_draw = "、".join(caps["unsupported_drawing"])
    unsup_phys = "、".join(caps["unsupported_physics"])

    ann_line = (
        "- **非流体工程尺寸标注已支持（内核特征树自动生成）**：内核自动从几何图元提取完整工程尺寸（分流树各级宽/跨度、分支间距、过渡段、窄缝、腔室、障碍物及角度、微柱），"
        "并在前端提供用户勾选；仅需对跨组件自定义间距按需补充 `chip.dim(p1, p2, label=None, offset=0)` / `chip.dim_angle(...)`（绝不混入流体域或 COMSOL，导出到 DXF 独立 `ANNOTATIONS` 图层）。"
        if caps["dim_annotations"]
        else "- **工程尺寸标注暂未开放**：引擎仅输出真实流体几何与端口标记，禁止把文字/尺寸线画进流体域。"
    )

    if role == "cad":
        return (
            "【运行时能力真源（严禁偷懒）】\n"
            "- 凡真实 2D/2.5D 微流控流体几何（大规模 64/128 路并联阵列、微米级窄缝/楔形/微柱、光滑曲线/螺旋/泪滴、多层堆叠器官芯片）"
            "均 100% 支持，严禁以复杂或通道多为由缩减数量或偷懒近似。\n"
            f"{ann_line}\n"
            f"- 当前暂不支持的制图附加项仅限：{unsup_draw}（严禁伪造这些图形混入流体多边形）。"
        )

    if role in {"cad_vision", "review"}:
        return (
            "【运行时能力边界与审查准则】\n"
            "- 对**真实几何偷懒或缺陷**（如 64 路只画几路、漏画微柱/楔形障碍、曲线画成生硬折线、流体断连/粘连）必须严格打回修正。\n"
            f"- 当前暂不支持的附加项（严格闭集）：制图类[{unsup_draw}]；物理场类[{unsup_phys}]。\n"
            "- **严禁因缺少上述暂不支持的制图附加项（如局部放大详图、文字图注框、SVG）或可选尺寸标注样式不完美而打回 `revise_cad` / `cad`**；"
            "主体流体几何合格即可放行 `pass`。"
        )

    # default: main
    return (
        "【运行时能力边界（自动同步，严禁偷懒）】\n"
        "- **严禁偷懒红线**：凡真实微流控流体几何（64/128 路并联阵列、微米级窄缝/楔形/微柱、光滑曲线、多层堆叠芯片）全部支持，"
        "严禁以结构复杂或尺寸细微为由拒绝、缩减通道数量或声称不支持。\n"
        f"{ann_line}\n"
        f"- **仅限以下暂未开放的附加项**允许如实告知用户：制图类[{unsup_draw}]；仿真物理场类[{unsup_phys}]。"
        "遇到此类附加要求时，**不要拒绝主体芯片设计**，照常提交完整主体 CAD 需求单，并在 `summary_steps` 中用 1 句话坦诚告知用户该附加项当前版本暂不支持。"
    )
