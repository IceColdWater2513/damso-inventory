# -*- mode: python ; coding: utf-8 -*-

a = Analysis(
    ['run_bridge.py'],
    pathex=['.'],
    binaries=[],
    datas=[],
    hiddenimports=['server', 'snd_goods_driver', 'extremepos_bridge', 'config', 'win32com.client', 'pythoncom'],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='담소_전산재고_브리지',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=True,
)
