#!/usr/bin/env python3
"""在项目私有目录暂存飞书测试应用凭据。"""

import argparse
import getpass
import json
import os
from pathlib import Path
import sys
import tempfile
import warnings


def save_bot(number, destination, allow_replace):
    replace_existing = destination.exists()
    if replace_existing:
        if not allow_replace:
            print(f"机器人 {number} 的配置已存在，已跳过。")
            return
        if input(f"替换机器人 {number} 的已有配置？[y/N] ").strip().lower() != "y":
            return

    print(f"录入机器人 {number}")
    app_id = input("飞书 App ID：").strip()
    if not app_id:
        sys.exit("App ID 不能为空。")
    app_secret = getpass.getpass("飞书 App Secret（输入隐藏）：").strip()
    if not app_secret:
        sys.exit("App Secret 不能为空。")

    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=destination.parent,
                                     delete=False) as staging:
        try:
            json.dump({"appId": app_id, "appSecret": app_secret}, staging)
            staging.write("\n")
            staging.flush()
            os.fsync(staging.fileno())
            if replace_existing:
                os.replace(staging.name, destination)
            else:
                try:
                    os.link(staging.name, destination)
                except FileExistsError:
                    sys.exit(f"机器人 {number} 的配置已存在，本次未覆盖。")
        finally:
            Path(staging.name).unlink(missing_ok=True)
    print(f"机器人 {number} 已保存到 .local/{destination.name}。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bot", type=int, choices=(1, 2), help="只录入或更新指定机器人")
    args = parser.parse_args()
    if not sys.stdin.isatty():
        sys.exit("请在本机交互终端中运行此命令。")
    warnings.simplefilter("error", getpass.GetPassWarning)
    private_dir = Path(__file__).resolve().parents[1] / ".local"
    if private_dir.is_symlink():
        sys.exit("项目的 .local 指向其他位置，已停止保存。")
    private_dir.mkdir(mode=0o700, exist_ok=True)
    private_dir.chmod(0o700)
    for number, filename in enumerate(("feishu-test.json", "feishu-test-2.json"), start=1):
        if args.bot is None or args.bot == number:
            save_bot(number, private_dir / filename, allow_replace=args.bot is not None)


if __name__ == "__main__":
    try:
        main()
    except (EOFError, KeyboardInterrupt):
        sys.exit("\n已取消。")
    except getpass.GetPassWarning:
        sys.exit("终端无法隐藏输入，请使用本机终端重试。")
