"""Layer 2A (Content/UI): ANSI terminal renderer reshaped live by Tornus."""

from __future__ import annotations

from typing import Any

RESET = "\x1b[0m"
CYAN = "\x1b[36m"
YELLOW = "\x1b[33m"
DIM = "\x1b[90m"
BOLD = "\x1b[1m"


def render_frame(state: dict[str, Any], width: int = 62, height: int = 18) -> str:
    grid = [[" " for _ in range(width)] for _ in range(height)]
    cx = width // 2
    cy = height // 2

    # Central star
    grid[cy][cx] = "@"

    for body in state.get("bodies", []):
        for tx, ty in body.get("trail", [])[:-1]:
            gx = int(round(cx + tx))
            gy = int(round(cy + ty))
            if 0 <= gx < width and 0 <= gy < height and grid[gy][gx] == " ":
                grid[gy][gx] = "."
        gx = int(round(cx + float(body.get("x", 0.0))))
        gy = int(round(cy + float(body.get("y", 0.0))))
        if 0 <= gx < width and 0 <= gy < height:
            grid[gy][gx] = str(body.get("symbol", "*"))[0]

    border = "+" + "-" * width + "+"
    lines = [
        f"{BOLD}{CYAN}TORNUS LIVE PYTHON TUI (Non-Browser HttpHostAdapter){RESET}",
        f"{DIM}tick={state.get('tick', 0)}  elapsed={state.get('elapsed', 0.0):.1f}s  speed={state.get('speed', 1.0):.2f}x  bodies={len(state.get('bodies', []))}{RESET}",
        border,
    ]
    for row in grid:
        lines.append("|" + "".join(row) + "|")
    lines.append(border)

    body_summary = "  ".join(
        f"{YELLOW}{b['name']}{RESET}({b.get('x', 0):+.1f},{b.get('y', 0):+.1f})"
        for b in state.get("bodies", [])
    )
    lines.append(body_summary)
    return "\n".join(lines)
