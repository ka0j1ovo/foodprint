# -*- coding: utf-8 -*-
"""给 places.json 里缺坐标的地点补上坐标（用 OpenStreetMap 的 Nominatim）。

    python tools/geocode.py            # 补全缺坐标的地点
    python tools/geocode.py --dry-run  # 只看会查到什么，不写文件

注意：要联网，Nominatim 限速 1 次/秒，脚本已经 sleep 了。
查出来的坐标是"地名中心"（城市/县城的中心点），不是拍摄点。
查错了就直接在 places.json 里改 lat / lng。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = "footprint-album/1.0 (personal photo site)"


def search(query: str) -> dict | None:
    params = {
        "q": query,
        "format": "jsonv2",
        "limit": 1,
        "countrycodes": "cn",
        "accept-language": "zh-CN",
    }
    url = "https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        data = json.loads(urllib.request.urlopen(request, timeout=30).read().decode("utf-8"))
    except Exception as error:
        print(f"  ! 查询失败：{error}")
        return None
    finally:
        time.sleep(1.2)
    return data[0] if data else None


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--places", default=os.path.join(ROOT, "places.json"))
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    with open(args.places, encoding="utf-8") as handle:
        data = json.load(handle)
    places = data.get("places", data if isinstance(data, list) else [])

    todo = [p for p in places if not isinstance(p.get("lat"), (int, float))]
    if not todo:
        print("所有地点都有坐标了。")
        return 0

    print(f"{len(todo)} 个地点缺坐标，开始查…")
    changed = 0
    for place in todo:
        name = place.get("name", "").strip()
        if not name:
            continue
        query = name
        if place.get("province") and place["province"] not in name:
            query = f"{name} {place['province']}"
        result = search(query)
        if not result:
            print(f"  ? {name}：没查到，先留空")
            continue
        lat, lng = float(result["lat"]), float(result["lon"])
        print(f"  · {name} -> {lat:.5f}, {lng:.5f}  ({result.get('display_name', '')[:60]})")
        if not args.dry_run:
            place["lat"], place["lng"] = round(lat, 5), round(lng, 5)
            changed += 1

    if args.dry_run:
        print("\n干跑，没有写文件。")
        return 0
    with open(args.places, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print(f"\n写回 {args.places}，补了 {changed} 个。查错的直接改 lat / lng。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
