# APK disabled

APK packaging is not used for `luci-status-network-devices`.

For the current R50 release, build and install the OpenWrt package as IPK:

```powershell
python .\packaging\build_ipk.py --version 1.0.4-r50
```

```sh
opkg install /tmp/luci-status-network-devices_1.0.4-r50_all.ipk
```
