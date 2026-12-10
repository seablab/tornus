"""Layer 2B (Systems): Core simulation state and tick physics for the live Python TUI."""

from __future__ import annotations

import math
from typing import Any


def create_initial_state() -> dict[str, Any]:
    return {
        "tick": 0,
        "elapsed": 0.0,
        "paused": False,
        "speed": 1.0,
        "gravity": 0.0,
        "bodies": [
            {"name": "Alpha", "symbol": "O", "orbit": 12.0, "angle": 0.0, "rate": 0.9, "trail": []},
            {"name": "Beta", "symbol": "*", "orbit": 7.5, "angle": 2.1, "rate": 1.65, "trail": []},
            {"name": "Gamma", "symbol": "+", "orbit": 16.5, "angle": 4.2, "rate": 0.55, "trail": []},
        ],
        "fps_history": [],
        "events": ["Simulation initialized"],
    }


def step_simulation(state: dict[str, Any], dt: float) -> None:
    if state.get("paused"):
        return
    speed = float(state.get("speed", 1.0))
    dt_eff = dt * speed
    state["tick"] = int(state.get("tick", 0)) + 1
    state["elapsed"] = float(state.get("elapsed", 0.0)) + dt_eff

    for body in state.get("bodies", []):
        body["angle"] = (float(body["angle"]) + float(body["rate"]) * dt_eff) % (math.tau)
        x = math.cos(body["angle"]) * float(body["orbit"])
        y = math.sin(body["angle"]) * float(body["orbit"]) * 0.48
        body["x"] = round(x, 2)
        body["y"] = round(y, 2)
        trail = body.setdefault("trail", [])
        trail.append((body["x"], body["y"]))
        if len(trail) > 10:
            del trail[:-10]
