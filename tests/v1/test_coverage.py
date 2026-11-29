"""The public capability matrix cannot overstate its evidence."""

from __future__ import annotations

from openverifiers.coverage import load, render


def test_capability_manifest_is_valid_and_explicit_about_context() -> None:
    entries = load()
    assert entries["physics_frames"]["status"] == "supported"
    assert "reference frame" in entries["physics_frames"]["contexts"]
    assert ("single-valued per context (a conflict is INCONSISTENT)"
            in entries["physics_frames"]["contexts"])
    assert entries["physics_fixed_mechanics"]["status"] == "supported"
    assert "positive mass" in entries["physics_fixed_mechanics"]["contexts"]
    assert entries["physics_fixed_momentum"]["status"] == "supported"
    assert "duration" in entries["physics_fixed_momentum"]["contexts"]
    assert entries["physics_fixed_energy"]["status"] == "supported"
    assert "start and end positions" in entries["physics_fixed_energy"]["contexts"]
    assert entries["physics_fixed_collisions"]["status"] == "supported"
    assert "left and right bodies" in entries["physics_fixed_collisions"]["contexts"]
    assert entries["physics_fixed_rotation"]["status"] == "supported"
    assert "declared rotation axis" in entries["physics_fixed_rotation"]["contexts"]
    assert entries["physics_fixed_gravity"]["status"] == "supported"
    assert ("signed coordinate-direction acceleration"
            in entries["physics_fixed_gravity"]["contexts"])
    assert entries["physics_fixed_plane"]["status"] == "supported"
    assert "both position and velocity components" in entries["physics_fixed_plane"]["contexts"]
    assert entries["physics_fixed_plane_mechanics"]["status"] == "supported"
    assert "both force components" in entries["physics_fixed_plane_mechanics"]["contexts"]
    assert entries["physics_fixed_projectile"]["status"] == "supported"
    assert "y-axis chosen as vertical" in entries["physics_fixed_projectile"]["contexts"]
    assert entries["jee_advanced_2025"]["status"] == "partial"
    assert "HSC syllabus coverage" in entries["jee_advanced_2025"]["exclusions"]
    assert entries["hsc_kinematics_generated"]["status"] == "partial"
    assert "official HSC exam coverage" in entries["hsc_kinematics_generated"]["exclusions"]
    assert entries["hsc_math_generated"]["status"] == "partial"
    assert "official HSC exam coverage" in entries["hsc_math_generated"]["exclusions"]
    assert entries["agent_workflow_checklist"]["status"] == "supported"
    assert "declared changes" in entries["agent_workflow_checklist"]["contexts"]
    assert entries["agent_repository_change_gate"]["status"] == "partial"
    assert ("policy-owned allowed argument keys and exact values"
            in entries["agent_repository_change_gate"]["contexts"])
    assert ("one combined policy-and-contract authorization receipt"
            in entries["agent_repository_change_gate"]["contexts"])
    assert ("repository revision and checked-out branch"
            in entries["agent_repository_change_gate"]["contexts"])
    assert "policy-owned allowed actor names" in entries["agent_repository_change_gate"]["contexts"]
    assert ("optional scan of changed regular files"
            in entries["agent_repository_change_gate"]["contexts"])
    assert ("detected Python/JavaScript/CUDA/Markdown/OV changes"
            in entries["agent_repository_change_gate"]["contexts"])
    assert "remote execution" in entries["agent_repository_change_gate"]["exclusions"]
    drafts = {name for name, entry in entries.items() if entry["draft"]}
    assert drafts == {"physics_optics", "physics_waves",       # held for packet 7
                      "physics_small_oscillations"}
    assert not entries["jee_advanced_2025"]["draft"]
    frameless = entries["frameless_physics"]
    assert frameless["status"] == "partial" and not frameless["draft"]
    assert "named reference frames" in frameless["exclusions"]


def test_capability_matrix_renders_only_recorded_scope() -> None:
    text = render()
    assert "SUPPORTED   physics_frames" in text
    assert "SUPPORTED   physics_fixed_mechanics" in text
    assert "SUPPORTED   physics_fixed_momentum" in text
    assert "SUPPORTED   physics_fixed_energy" in text
    assert "SUPPORTED   physics_fixed_collisions" in text
    assert "SUPPORTED   physics_fixed_rotation" in text
    assert "SUPPORTED   physics_fixed_gravity" in text
    assert "SUPPORTED   physics_fixed_plane" in text
    assert "SUPPORTED   physics_fixed_plane_mechanics" in text
    assert "SUPPORTED   physics_fixed_projectile" in text
    assert "PARTIAL     jee_advanced_2025" in text
    assert "PARTIAL     hsc_kinematics_generated" in text
    assert "PARTIAL     hsc_math_generated" in text
    assert "SUPPORTED   agent_workflow_checklist" in text
    assert "PARTIAL     agent_repository_change_gate" in text
    assert "physics_frames: One-dimensional fixed-frame Galilean kinematics" in text
    assert "agent_repository_change_gate: " in text and text.count("[DRAFT") == 3  # packet 7
