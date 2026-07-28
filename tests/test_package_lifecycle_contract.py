#!/usr/bin/env python3
from __future__ import annotations

import ast
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "packaging" / "build_ipk.py"
SDK_MAKEFILE = ROOT / "sdk" / "luci-status-network-devices" / "Makefile"


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def load_script_constants() -> dict[str, str]:
    tree = ast.parse(BUILD.read_text(encoding="utf-8"), filename=str(BUILD))
    scripts: dict[str, str] = {}
    for node in tree.body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name) or target.id not in {"PREINST", "POSTINST", "PRERM", "POSTRM"}:
            continue
        scripts[target.id] = ast.literal_eval(node.value)
    return scripts


def check_shell_syntax(scripts: dict[str, str]) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        for name, script in scripts.items():
            path = Path(tmp) / name.lower()
            path.write_text(script, encoding="utf-8", newline="\n")
            subprocess.run(["sh", "-n", str(path)], check=True)


def load_sdk_script(makefile: str, script_name: str) -> str:
    marker = f"define Package/$(PKG_NAME)/{script_name}\n"
    require(marker in makefile, f"missing SDK {script_name}")
    body = makefile.split(marker, 1)[1].split("\nendef", 1)[0]
    return body.replace("$$", "$")


def run_upgrade_restore_scenario(preinst: str, postinst: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        config_dir = root / "etc" / "config"
        config_dir.mkdir(parents=True)
        config_file = config_dir / "network_devices"
        vault_file = config_dir / "network_devices_credentials"
        original_config = (
            "config mesh_node 'mesh_only'\n"
            "\toption ip '192.0.2.2'\n"
            "\toption login 'root'\n"
        )
        original_vault = (
            "config credential 'node_test'\n"
            "\toption password 'not-a-real-password'\n"
        )
        config_file.write_text(original_config, encoding="utf-8", newline="\n")
        vault_file.write_text(original_vault, encoding="utf-8", newline="\n")

        subprocess.run(["sh"], input=sandbox_script(preinst, root), text=True, check=True)
        config_file.unlink()
        vault_file.unlink()

        restore_prefix = postinst.split("\ncleanup_obsolete_via_labels() {", 1)[0] + "\nexit 0\n"
        subprocess.run(["sh"], input=sandbox_script(restore_prefix, root), text=True, check=True)

        require(config_file.read_text(encoding="utf-8") == original_config, "mesh-only config was not restored exactly")
        require(vault_file.read_text(encoding="utf-8") == original_vault, "credential vault was not restored exactly")


def sandbox_script(script: str, root: Path, prelude: str = "") -> str:
    protected = (
        (
            "grep -v '/usr/libexec/network-devices/traffic_history.sh sample'",
            "__ND_CRON_GREP__",
        ),
        (
            "echo '* * * * * /usr/libexec/network-devices/traffic_history.sh sample",
            "__ND_CRON_ECHO__",
        ),
    )
    placeholders = (
        ("/mnt/ROUTER-LOGS", "__ND_ROOT__/mnt/ROUTER-LOGS"),
        ("/mnt/OPKG", "__ND_ROOT__/mnt/OPKG"),
        ("/usr", "__ND_ROOT__/usr"),
        ("/www", "__ND_ROOT__/www"),
        ("/etc", "__ND_ROOT__/etc"),
        ("/tmp", "__ND_ROOT__/tmp"),
    )
    transformed = script
    for source, token in protected:
        transformed = transformed.replace(source, token)
    for source, target in placeholders:
        transformed = transformed.replace(source, target)
    transformed = transformed.replace("__ND_ROOT__", root.as_posix())
    transformed = transformed.replace(
        "__ND_CRON_GREP__",
        "grep -v '/usr/libexec/network-devices/traffic_history.sh sample'",
    )
    transformed = transformed.replace(
        "__ND_CRON_ECHO__",
        "echo '* * * * * /usr/libexec/network-devices/traffic_history.sh sample",
    )

    return (
        "logger() { :; }\n"
        "uci() { :; }\n"
        "nft() { :; }\n"
        "lua() { :; }\n"
        "jsonfilter() { printf 'false'; }\n"
        "pidof() { :; }\n"
        "kill() { :; }\n"
        + prelude
        + transformed
    )


def write_executable(path: Path, content: str = "#!/bin/sh\nexit 0\n") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")
    path.chmod(0o755)


def prepare_installed_payload(root: Path) -> None:
    (root / "tmp").mkdir(parents=True, exist_ok=True)
    (root / "etc" / "config").mkdir(parents=True, exist_ok=True)
    for helper in ("credentials.sh", "traffic_history.sh", "priority_device.sh"):
        write_executable(root / "usr" / "libexec" / "network-devices" / helper)
    for service in ("cron", "qosify", "firewall", "network_devices_priority_sync"):
        write_executable(root / "etc" / "init.d" / service)


def run_clean_install_scenario(preinst: str, postinst: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        prepare_installed_payload(root)

        subprocess.run(["sh"], input=sandbox_script(preinst, root), text=True, check=True)
        config = root / "etc" / "config" / "network_devices"
        require(config.exists(), "clean preinst must create the package configuration")

        subprocess.run(["sh"], input=sandbox_script(postinst, root), text=True, check=True)
        cron = (root / "etc" / "crontabs" / "root").read_text(encoding="utf-8")
        require(
            cron.count("/usr/libexec/network-devices/traffic_history.sh sample") == 1,
            "clean postinst must install exactly one traffic sampler",
        )
        require(config.exists(), "clean postinst must retain the package configuration")


def seed_removal_tree(root: Path) -> tuple[Path, Path]:
    package_paths = (
        root / "usr" / "libexec" / "network-devices" / "traffic_history.sh",
        root / "usr" / "share" / "network-devices" / "release.json",
        root / "usr" / "share" / "luci" / "menu.d" / "luci-status-network-devices.json",
        root / "usr" / "share" / "rpcd" / "acl.d" / "luci-status-network-devices.json",
        root / "usr" / "lib" / "lua" / "luci" / "i18n" / "network-devices.ru.lmo",
        root / "www" / "luci-static" / "resources" / "view" / "status" / "network_devices.js",
        root / "etc" / "config" / "network_devices",
        root / "etc" / "config" / "network_devices_credentials",
        root / "tmp" / "lib" / "network-devices-history" / "sample",
        root / "tmp" / "lock" / "network-devices-traffic-history" / "owner",
        root / "tmp" / "network_devices_asic" / "discovery.json",
        root / "tmp" / "network_devices_discovery" / "topology_snapshot.json",
        root / "tmp" / "network_devices_mesh" / "node_cache" / "node.json",
        root / "tmp" / "network-devices-debug" / "manage.log",
        root / "tmp" / "network-devices-asic.scan-one" / "owner",
        root / "tmp" / "network-devices-asic.scan-two" / "result.json",
        root / "tmp" / "network_devices_optional_deps.log",
        root / "tmp" / "network_devices_cron.123",
        root / "tmp" / "network_devices_cron_rm.456",
        root / "tmp" / "network-devices-debug-migrate.lock",
        root / "mnt" / "ROUTER-LOGS" / "network-devices-history" / "sample",
        root / "mnt" / "OPKG" / "network-devices-debug" / "manage.log",
        root / "mnt" / "OPKG" / "router-logs" / "network-devices-debug" / "manager.log",
    )
    for path in package_paths:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("owned\n", encoding="utf-8")

    unrelated = root / "etc" / "config" / "unrelated-service"
    unrelated.write_text("keep\n", encoding="utf-8")
    unrelated_tmp = root / "tmp" / "network-devices-unrelated" / "keep"
    unrelated_tmp.parent.mkdir(parents=True, exist_ok=True)
    unrelated_tmp.write_text("keep\n", encoding="utf-8")
    crontab = root / "etc" / "crontabs" / "root"
    crontab.parent.mkdir(parents=True, exist_ok=True)
    crontab.write_text(
        "* * * * * /usr/libexec/network-devices/traffic_history.sh sample >/dev/null 2>&1\n"
        "17 * * * * /usr/bin/unrelated-job\n",
        encoding="utf-8",
        newline="\n",
    )
    (root / "tmp" / "network-devices-debug.path").write_text(
        (root / "mnt" / "OPKG" / "router-logs" / "network-devices-debug").as_posix() + "\n",
        encoding="utf-8",
    )
    return unrelated, unrelated_tmp, crontab


def run_full_removal_scenario(postrm: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        prepare_installed_payload(root)
        unrelated, unrelated_tmp, crontab = seed_removal_tree(root)

        subprocess.run(
            ["sh", "-s", "--", "remove"],
            input=sandbox_script(postrm, root),
            text=True,
            check=True,
        )

        require(not (root / "usr" / "libexec" / "network-devices").exists(), "runtime directory remained")
        require(not (root / "usr" / "share" / "network-devices").exists(), "release metadata remained")
        require(not (root / "etc" / "config" / "network_devices").exists(), "main config remained")
        require(
            not (root / "etc" / "config" / "network_devices_credentials").exists(),
            "credential vault remained",
        )
        require(not (root / "tmp" / "lib" / "network-devices-history").exists(), "temporary history remained")
        require(
            not (root / "tmp" / "lock" / "network-devices-traffic-history").exists(),
            "traffic history lock remained",
        )
        require(not (root / "tmp" / "network_devices_asic").exists(), "ASIC cache remained")
        require(not (root / "tmp" / "network_devices_discovery").exists(), "discovery cache remained")
        require(not (root / "tmp" / "network_devices_mesh").exists(), "repeater cache remained")
        require(
            not list((root / "tmp").glob("network-devices-asic.*")),
            "ASIC scan directory remained",
        )
        require(
            not (root / "tmp" / "network_devices_optional_deps.log").exists(),
            "optional dependency log remained",
        )
        require(
            not list((root / "tmp").glob("network_devices_cron.*"))
            and not list((root / "tmp").glob("network_devices_cron_rm.*")),
            "temporary cron file remained",
        )
        require(
            not (root / "tmp" / "network-devices-debug-migrate.lock").exists(),
            "debug-log migration lock remained",
        )
        require(
            not (root / "mnt" / "ROUTER-LOGS" / "network-devices-history").exists(),
            "persistent history remained",
        )
        require(
            not (root / "mnt" / "OPKG" / "router-logs" / "network-devices-debug").exists(),
            "selected persistent debug log remained",
        )
        require(
            not (root / "tmp" / "network-devices-debug.path").exists(),
            "debug-log path state remained",
        )
        require(unrelated.read_text(encoding="utf-8") == "keep\n", "unrelated configuration was removed")
        require(unrelated_tmp.read_text(encoding="utf-8") == "keep\n", "unrelated temporary data was removed")
        cron = crontab.read_text(encoding="utf-8")
        require("network-devices/traffic_history.sh" not in cron, "traffic cron entry remained")
        require("/usr/bin/unrelated-job" in cron, "unrelated cron entry was removed")

        subprocess.run(
            ["sh", "-s", "--", "remove"],
            input=sandbox_script(postrm, root),
            text=True,
            check=True,
        )
        require(unrelated.read_text(encoding="utf-8") == "keep\n", "repeated removal damaged unrelated state")
        require(unrelated_tmp.read_text(encoding="utf-8") == "keep\n", "repeated removal damaged unrelated temp data")


def run_upgrade_removal_guard_scenario(prerm: str, postrm: str) -> None:
    for name, script in (("prerm", prerm), ("postrm", postrm)):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            marker = root / "etc" / "config" / "network_devices"
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text("keep during upgrade\n", encoding="utf-8")
            subprocess.run(
                ["sh", "-s", "--", "upgrade"],
                input=sandbox_script(script, root),
                text=True,
                check=True,
            )
            require(marker.exists(), f"{name} removed package state during upgrade")


def main() -> None:
    scripts = load_script_constants()
    require(set(scripts) == {"PREINST", "POSTINST", "PRERM", "POSTRM"}, "missing package lifecycle script")
    check_shell_syntax(scripts)
    run_clean_install_scenario(scripts["PREINST"], scripts["POSTINST"])
    run_upgrade_restore_scenario(scripts["PREINST"], scripts["POSTINST"])
    run_upgrade_removal_guard_scenario(scripts["PRERM"], scripts["POSTRM"])
    run_full_removal_scenario(scripts["POSTRM"])

    preinst = scripts["PREINST"]
    postinst = scripts["POSTINST"]
    prerm = scripts["PRERM"]
    postrm = scripts["POSTRM"]
    makefile = SDK_MAKEFILE.read_text(encoding="utf-8")
    sdk_scripts = {
        name.upper(): load_sdk_script(makefile, name)
        for name in ("preinst", "postinst", "prerm", "postrm")
    }
    check_shell_syntax(sdk_scripts)
    run_clean_install_scenario(sdk_scripts["PREINST"], sdk_scripts["POSTINST"])
    run_upgrade_restore_scenario(sdk_scripts["PREINST"], sdk_scripts["POSTINST"])
    run_upgrade_removal_guard_scenario(sdk_scripts["PRERM"], sdk_scripts["POSTRM"])
    run_full_removal_scenario(sdk_scripts["POSTRM"])

    require("config device_hint" not in preinst, "upgrade backup must not depend on device_hint sections")
    require("config device_hint" not in postinst, "upgrade restore must not depend on device_hint sections")
    require('preserve_file "$CONFIG_FILE"' in preinst, "main UCI config must be preserved")
    require('preserve_file "$VAULT_FILE"' in preinst, "credential vault must be preserved")
    require('restore_config "$CONFIG_FILE"' in postinst, "main UCI config must be restored")
    require('restore_vault "$VAULT_FILE"' in postinst, "credential vault must be restored")
    require("chmod 700 \"$UPGRADE_STATE_DIR\"" in preinst, "upgrade state directory must be private")
    require(postinst.count("chmod 600") >= 4, "restored configuration and vault must be secured")
    require(
        postinst.index('credentials.sh migrate') < postinst.index('rm -rf "$UPGRADE_STATE_DIR"'),
        "upgrade backup must remain available until credential migration succeeds",
    )
    for script_name, script in {"prerm": prerm, "postrm": postrm}.items():
        require("upgrade|failed-upgrade|abort-upgrade" in script, f"{script_name} must not clean state during upgrade")
    require(
        "rm -rf /tmp/network-devices-opkg-upgrade" in postrm,
        "full removal must clean an abandoned upgrade backup",
    )
    required_runtime_cleanup = (
        "/tmp/network_devices_asic",
        "/tmp/network_devices_discovery",
        "/tmp/network_devices_mesh",
        "/tmp/network-devices-asic.*",
        "/tmp/lock/network-devices-traffic-history",
        "/tmp/network-devices-debug-migrate.lock",
        "/tmp/network_devices_optional_deps.log",
        "/tmp/network_devices_cron.*",
    )
    for path in required_runtime_cleanup:
        require(path in postrm, f"full removal is missing runtime cleanup path: {path}")
    require(
        '*"/usr/libexec/network-devices/"*' in postrm,
        "worker shutdown must match the exact package runtime directory",
    )
    require("pkill" not in postrm and "killall" not in postrm, "worker shutdown must not use broad process matching")
    require(
        postrm.index("\nstop_runtime_workers\n") < postrm.index("\ncleanup_runtime_state\n"),
        "workers must stop before runtime caches are removed",
    )

    require(
        "define Package/$(PKG_NAME)/preinst" in makefile,
        "OpenWrt SDK package must have the same pre-upgrade preservation stage",
    )
    require("config device_hint" not in makefile, "SDK migration must accept mesh-only and other valid configs")
    require(
        makefile.count("upgrade|failed-upgrade|abort-upgrade") == 2,
        "SDK prerm and postrm must both distinguish upgrade from removal",
    )
    require(
        'preserve_file "$$VAULT_FILE"' in makefile and 'restore_vault "$$VAULT_FILE"' in makefile,
        "SDK package must preserve the credential vault",
    )
    require(
        sdk_scripts["POSTRM"].rstrip("\n") == postrm.rstrip("\n"),
        "direct and SDK postrm scripts must be identical",
    )

    print("package lifecycle contract: PASS")


if __name__ == "__main__":
    main()
