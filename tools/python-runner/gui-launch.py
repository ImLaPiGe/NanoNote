# -*- coding: utf-8 -*-
"""给 .pyw 用的小启动器。

宿主起子进程时固定带 windowsHide（Windows 的 STARTUPINFO 里是 SW_HIDE），
GUI 程序第一次 ShowWindow 会被这个标志吞掉，窗口就一直是隐藏的，看起来像卡死。
这里用同一个 python.exe 再起一层：新进程拿自己的 nCmdShow，窗口正常显示；
stdout/stderr 仍然接回宿主的管道，报错看得到；本进程等它退出并原样返回退出码，
宿主仍然能 /T 杀掉整棵树。
"""
import subprocess
import sys


def main():
    if len(sys.argv) < 3:
        sys.stderr.write("usage: gui-launch.py <python.exe> <script.pyw> [args...]\n")
        return 2
    py = sys.argv[1]
    script = sys.argv[2]
    rest = sys.argv[3:]
    try:
        p = subprocess.Popen([py, script] + rest)
    except OSError as e:
        sys.stderr.write("启动失败：%s\n" % e)
        return 1
    return p.wait()


if __name__ == "__main__":
    sys.exit(main())
