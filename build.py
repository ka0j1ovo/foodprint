# -*- coding: utf-8 -*-
"""把 photo/ 里的照片编成"按地点"的相册。

    python build.py            # 增量：只压缩新增或改动的照片
    python build.py --force    # 全部重新压缩

输入：
    places.json               地点清单（地名、坐标、包含哪些照片），由 tools/tag.html 导出
    photo/<任意子目录>/        原始照片（不进 Git，脚本只读）

生成：
    assets/photos/<id>/NNN.jpg     网页用大图（长边 1600）
    assets/photos/<id>/t/NNN.jpg   照片墙缩略图（长边 720）
    data/places.js                 前端数据（window.FOOTPRINT）
    tools/seed.js                  标注工具用的已命名数据（window.SAVED_PLACES）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
from datetime import datetime

from PIL import Image, ImageEnhance, ImageOps, ImageStat

ROOT = os.path.dirname(os.path.abspath(__file__))
MAX_EDGE = 1600
THUMB_EDGE = 720
QUALITY = 84
THUMB_QUALITY = 78
IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")

MONTHS_CN = ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"]


def exif_datetime(path: str) -> datetime | None:
    """只读 EXIF 拍摄时间（DateTimeOriginal / DateTimeDigitized）；没有就返回 None。"""
    try:
        with Image.open(path) as image:
            exif = image.getexif()
            try:
                sub = exif.get_ifd(0x8769)
            except Exception:
                sub = {}
            raw = sub.get(36867) or sub.get(36868) or exif.get(36867) or exif.get(36868)
            if raw:
                return datetime.strptime(str(raw)[:19], "%Y:%m:%d %H:%M:%S")
    except Exception:
        return None
    return None


def fallback_datetime(path: str) -> datetime:
    """没有拍摄时间时，先看 EXIF 的 DateTime（306），再看文件修改时间。"""
    try:
        with Image.open(path) as image:
            raw = image.getexif().get(306)
            if raw:
                return datetime.strptime(str(raw)[:19], "%Y:%m:%d %H:%M:%S")
    except Exception:
        pass
    return datetime.fromtimestamp(os.path.getmtime(path))


def taken_at(path: str) -> datetime:
    value = exif_datetime(path)
    if value:
        return value
    return fallback_datetime(path)


def average_color(image: Image.Image) -> str:
    stat = ImageStat.Stat(image.resize((8, 8)))
    r, g, b = (int(v) for v in stat.mean[:3])
    return f"#{r:02x}{g:02x}{b:02x}"


def apply_edit(image: Image.Image, edit: dict | None) -> Image.Image:
    """套用修图参数：先裁剪，再调亮度/对比度/饱和度。"""
    if not edit:
        return image
    crop = edit.get("crop")
    if crop and len(crop) == 4:
        width, height = image.size
        try:
            x, y, cw, ch = (float(value) for value in crop)
            box = (int(width * x), int(height * y), int(width * (x + cw)), int(height * (y + ch)))
            box = (max(0, box[0]), max(0, box[1]), min(width, box[2]), min(height, box[3]))
            if box[2] - box[0] >= 16 and box[3] - box[1] >= 16:
                image = image.crop(box)
        except Exception:
            pass
    brightness = float(edit.get("b") or 0)
    contrast = float(edit.get("c") or 0)
    saturation = float(edit.get("s") or 0)
    if brightness:
        image = ImageEnhance.Brightness(image).enhance(max(0.2, 1 + brightness / 100))
    if contrast:
        image = ImageEnhance.Contrast(image).enhance(max(0.2, 1 + contrast / 100))
    if saturation:
        image = ImageEnhance.Color(image).enhance(max(0.0, 1 + saturation / 100))
    return image


def optimize(src: str, dst: str, edge: int, quality: int, force: bool,
             edit: dict | None = None) -> tuple[int, int]:
    """压到长边 edge，返回最终像素尺寸。"""
    need = (force or edit is not None or not os.path.exists(dst)
            or os.path.getmtime(dst) < os.path.getmtime(src))
    if need:
        image = ImageOps.exif_transpose(Image.open(src)).convert("RGB")
        image = apply_edit(image, edit)
        image.thumbnail((edge, edge), Image.LANCZOS)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        image.save(dst, "JPEG", quality=quality, optimize=True, progressive=True)
    with Image.open(dst) as image:
        return image.size


CITY_ALIASES = {
    "香格里拉": "迪庆（香格里拉/德钦）",
    "虎跳峡": "迪庆（香格里拉/德钦）",
    "西双版纳": "西双版纳景洪",
    "沙县": "三明沙县",
    "伊犁": "特克斯",
    "肃南": "张掖",
    "海西州": "德令哈",
    "可可西里": "格尔木",
    "景泰": "白银",
}


# 已经去过的地方，按实际特征挑的（新地点会走下面的自动规则，也可以在 tools 里改）
DEFAULT_EMOJI = {
    "上海": "🥟",
    "成都": "🌶️",
    "兰州": "🍜",
    "西双版纳": "🥭",
    "金华": "🥮",
    "香格里拉": "🍄",
    "伊犁": "🐑",
    "喀什": "🍢",
    "宜昌": "🍲",
    "瑞丽": "🍍",
    "大理": "🍄",
    "腾冲": "🍜",
    "厦门": "🦪",
    "尤溪": "🍜",
    "格尔木": "🍖",
    "西宁": "🥟",
    "恩施": "🍲",
    "杭州": "🍵",
    "金城江": "🍜",
    "兰溪": "🍜",
    "南平": "🍲",
    "库车": "🍢",
    "张掖": "🍜",
    "徐州": "🍲",
    "扬州": "🍚",
    "枣庄": "🍲",
    "沙县": "🥟",
    "特克斯": "🐑",
    "珠海": "🦪",
    "龙南": "🍲",
    "上饶": "🍗",
    "临海": "🥮",
    "乌鲁木齐": "🍢",
    "天水": "🌶️",
    "巴彦淖尔": "🐑",
    "开封": "🥟",
    "德令哈": "🍖",
    "昭苏": "🥛",
    "洛阳": "🍜",
    "淮北": "🍜",
    "潮州": "🦆",
    "西安": "🥙",
    "铜陵": "🍲",
    "长寿": "🍰",
    "长汀": "🍲",
    "马鞍山": "🍗",
    "万州": "🍲",
    "东山": "🦐",
    "丽江": "🍖",
    "义乌": "🥙",
    "仙居": "🍜",
    "华山": "🍜",
    "华州": "🍜",
    "婺源": "🍲",
    "宣恩": "🍲",
    "弋阳": "🍲",
    "新余": "🍗",
    "无锡": "🥟",
    "日照": "🦐",
    "昆明": "🍜",
    "景泰": "🍲",
    "桐城": "🍲",
    "河源": "🍗",
    "漳州": "🍜",
    "良渚": "🍚",
    "虎跳峡": "🍲",
    "贵阳": "🍜",
    "资兴": "🍜",
    "连云港": "🐟",
    "郑州": "🍲",
    "韶关": "🐟",
}


ALBUM_EMOJI = {
    "2元面包": "🍞",
    "三大炮": "🍡",
    "三文鱼丼饭": "🍣",
    "三角粿": "🥟",
    "三角鞋": "🥟",
    "东河肉饼": "🫓",
    "中东菜": "🥙",
    "中仙豆腐": "🍲",
    "乡野厨房": "🍽️",
    "乳扇玫瑰鲜奶茶": "🧋",
    "云腿千层": "🥐",
    "五丁包": "🥟",
    "兰溪牛肉面": "🍜",
    "兰州牛肉面": "🍜",
    "军舰寿司": "🍣",
    "冰淇淋": "🍦",
    "凉虾": "🍧",
    "包子": "🥟",
    "华山脚下的番茄鸡蛋面": "🍜",
    "南雄烧鸭粉": "🍜",
    "叁福食堂炸猪排咖喱蛋包饭": "🍛",
    "叶儿粑": "🍡",
    "咖喱虾": "🦐",
    "咖喱角": "🥟",
    "咖喱鸡排蛋包饭": "🍛",
    "咖喱蛋包饭": "🍛",
    "哈密瓜": "🍈",
    "四果汤": "🍧",
    "四红果美式": "☕",
    "土家掉渣烧饼": "🫓",
    "大条面": "🍜",
    "大盘鸡单人份": "🍗",
    "大盘鸡炒米粉": "🍜",
    "大肉饼": "🫓",
    "天水麻辣烫": "🍲",
    "奶茶&三角包": "🧋",
    "奶茶": "🧋",
    "孔雀宴": "🦚",
    "山核桃&山枣": "🌰",
    "山野厨房": "🍽️",
    "干蒸排骨": "🍖",
    "干蒸菜": "🥬",
    "廷芳牛肉面": "🍜",
    "开阳馄饨": "🥟",
    "忘了是什么但很好吃的面包": "🍞",
    "快餐": "🍱",
    "恩施小土豆": "🥔",
    "扁肉&拌面": "🍜",
    "扇贝": "🦪",
    "扬州炒饭": "🍚",
    "披萨": "🍕",
    "抹茶布丁": "🍮",
    "拉面": "🍜",
    "掉渣烧饼": "🫓",
    "擀面皮": "🍜",
    "明笋炒肉": "🎋",
    "木棉花粉": "🍜",
    "杀猪粉": "🍜",
    "枣媳妇枣糕": "🍰",
    "桥头排骨": "🍖",
    "椒麻鸡": "🐔",
    "椰子": "🥥",
    "椰香红咖喱牛腩": "🍛",
    "椰香黄咖喱鸡": "🍛",
    "树莓味无糖百事可乐": "🥤",
    "水果": "🍉",
    "水洗酿皮": "🍜",
    "水煎包": "🥟",
    "永康肉麦饼": "🫓",
    "汉堡肉咖喱蛋包饭": "🍛",
    "汉堡肉": "🍔",
    "沈城油卷": "🥟",
    "沙茶粿条猪肉汤": "🍜",
    "沙茶面": "🍜",
    "泡鲁达": "🥥",
    "泥鳅粉干": "🍜",
    "泰国酸辣炒面": "🍜",
    "泰奶": "🧋",
    "泰式凉拌虾": "🦐",
    "泰式炸香蕉": "🍌",
    "泰式街边烤鸡&猪颈肉": "🍗",
    "泰式酸辣凉拌猪蹄": "🐷",
    "泰式酸辣凤爪": "🐔",
    "海肠捞饭": "🍚",
    "海苔饼": "🍘",
    "海鲜沙茶面": "🍜",
    "火山排骨": "🍖",
    "火烤酥油饼加生奶": "🥛",
    "灯盏粿": "🥟",
    "炒年糕": "🍢",
    "炒拨拉（羊杂）": "🐑",
    "炒炮仗": "🍜",
    "炒面片": "🍜",
    "炕锅羊肉": "🍲",
    "炸扁肉&烧麦": "🥟",
    "炸汉堡肉": "🍔",
    "炸洋芋": "🥔",
    "炸猪排": "🍖",
    "烙锅": "🍲",
    "烙馍": "🫓",
    "烤全羊": "🐑",
    "烤包子": "🥟",
    "烤饼": "🫓",
    "桂林米粉": "🍜",
    "桂花蜜藕": "🪷",
    "超市百宝箱": "🍬",
    "逅唐茶业": "🍵",
    "烧烤": "🍢",
    "烧饼夹鸡腿": "🍗",
    "烧麦": "🥟",
    "烫皮": "🍜",
    "焦糖凤梨鹅肝饭": "🍍",
    "煎包&鱼丸": "🥟",
    "煎包": "🥟",
    "煎饺": "🥟",
    "煲仔饭": "🍚",
    "牦牛肉串": "🍢",
    "牦牛肉米线&青稞饼": "🍜",
    "牦牛火锅": "🍲",
    "牛肉丸": "🐄",
    "牛肉刀削面": "🍜",
    "牛肉小饭": "🍚",
    "牛肉汤+饼丝": "🍲",
    "牛肉汤+饼": "🍲",
    "牛肉油面": "🍜",
    "牛肉滑蛋饭": "🍚",
    "牛骨粉": "🍜",
    "猪肉粉条饼": "🫓",
    "玉子烧&三文鱼&金枪鱼": "🍣",
    "瘦肉粿条粉": "🍜",
    "皮蛋瘦肉粥": "🥣",
    "福鼎肉片": "🥣",
    "稀豆粉": "🥣",
    "粉蒸鸡肉堡": "🍔",
    "粢饭": "🍙",
    "糁汤": "🥣",
    "红油抄手": "🥟",
    "红油包子": "🥟",
    "羊排抓饭": "🍚",
    "羊肉串": "🍢",
    "羊肉抓饭": "🍚",
    "羊肉烧麦": "🥟",
    "美式": "☕",
    "老厉饼": "🫓",
    "老朱蔬菜饼": "🫓",
    "肉沉子": "🥟",
    "肉酱土豆泥": "🥔",
    "肠粉": "🍜",
    "肯悦咖啡": "☕",
    "胡辣汤&牛肉盒": "🥣",
    "腊排骨": "🥓",
    "腊砂锅": "🍲",
    "腊肉腊肠": "🥓",
    "腐乳鸡翅": "🍗",
    "船粉": "🍜",
    "芒果糯米饭": "🥭",
    "芝士泡菜五花肉卷": "🌯",
    "苹果干": "🍎",
    "荔枝肉": "🍖",
    "菌子火锅": "🍄",
    "菜煎饼": "🫓",
    "菠萝糯米饭": "🍍",
    "萨莉亚": "🍝",
    "蛋挞": "🥧",
    "蛋糕": "🍰",
    "蜜瓜青柑": "🍹",
    "西红柿蛋花汤": "🍅",
    "豆花米线": "🍜",
    "越南春卷": "🌯",
    "辣椒炒肉拌面": "🍜",
    "辣肉面": "🍜",
    "过桥米线": "🍜",
    "退骨肉": "🍖",
    "酥油茶": "🍵",
    "酸角美式": "☕",
    "野生菌火腿焖饭": "🍄",
    "铜锣烧": "🥞",
    "青酱烩饭": "🍚",
    "面皮拼呱呱": "🍜",
    "韩式料理": "🥘",
    "韩式炒年糕": "🍢",
    "马三洋芋片": "🥔",
    "高铁揽锅菜": "🍲",
    "魏斯理菠萝牛肉堡": "🍔",
    "鲜花饼": "🌸",
    "鸡子粿": "🥟",
    "鸡肉卷饼": "🌯",
    "鸡肉炒米粉+年糕": "🍜",
    "鸡肉炒米粉年糕": "🍜",
    "鸡肉炒米粉拼年糕": "🍜",
    "鸡肉炒米粉拼馕": "🍜",
    "鸡肉米粉年糕馕": "🍜",
    "鸡腿抓饭": "🍚",
    "鸡蛋粑粑加炼乳": "🥞",
    "鸭三件": "🦆",
    "黄豆烧鸡爪": "🍗",
    "碎肉抓饭": "🍚",
    "五花肉拌粑粑": "🥓",
    "卤鸡米线": "🍜",
    "小土豆": "🥔",
    "酸奶": "🥛",
    "甜品自助": "🍰",
    "盒饭": "🍱",
    "铁板烧": "🍳",
    "馕": "🫓",
    "烤饼": "🫓",
}


EMOJI_RULES = [
    (("雪山", "冰川", "雪线", "雪峰", "雪山草原"), "🏔️"),
    (("丹霞", "雅丹", "沙漠", "戈壁", "荒漠", "土林", "石林"), "🏜️"),
    (("湖", "海子", "盐湖", "水库"), "🌊"),
    (("草原", "牧场", "湿地", "梯田", "花海", "花"), "🌾"),
    (("森林", "林海", "竹海", "雨林"), "🌲"),
    (("瀑布", "溪", "江", "河", "峡谷", "沟", "峡"), "🏞️"),
    (("古镇", "古城", "村落", "民俗", "老街", "苗寨", "村"), "🏮"),
    (("寺", "庙", "塔", "佛", "石窟", "教堂"), "🛕"),
    (("岛", "海岸", "海滩", "海湾", "沙滩"), "🏝️"),
    (("温泉",), "♨️"),
    (("城市", "都市", "天际线", "CBD"), "🏙️"),
]


def hex_to_rgb(value: str):
    try:
        value = str(value).lstrip("#")
        return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)
    except Exception:
        return None


def auto_emoji(name: str, city: dict | None, colors: list[str]) -> str:
    """先看城市标签和地名，再看照片的平均色。"""
    words = name
    if city:
        words += " " + " ".join(city.get("natureTags") or []) + " " + " ".join(city.get("cultureTags") or [])
        words += " " + str(city.get("name") or "")
    for keys, emoji in EMOJI_RULES:
        for key in keys:
            if key in words:
                return emoji

    rgb = [hex_to_rgb(color) for color in colors]
    rgb = [item for item in rgb if item]
    if not rgb:
        return "📍"
    r = sum(item[0] for item in rgb) / len(rgb)
    g = sum(item[1] for item in rgb) / len(rgb)
    b = sum(item[2] for item in rgb) / len(rgb)

    import colorsys

    hue, sat, val = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
    if sat < 0.16:
        return "🏙️" if val > 0.62 else "🏔️"
    if 0.45 <= hue < 0.75:
        return "🌊"
    if 0.22 <= hue < 0.45:
        return "🌲"
    if 0.05 <= hue < 0.22:
        return "🏜️"
    if hue >= 0.92 or hue < 0.05:
        return "🏮"
    return "🏙️"


CUISINE_BY_PROVINCE = {
    "上海": "江浙菜", "江苏": "江浙菜", "浙江": "江浙菜",
    "广东": "粤菜", "香港": "粤菜", "澳门": "粤菜",
    "四川": "川湘菜", "湖南": "川湘菜", "重庆": "川湘菜",
    "云南": "云贵菜", "贵州": "云贵菜",
    "陕西": "西北菜", "甘肃": "西北菜", "青海": "西北菜", "宁夏": "西北菜",
    "新疆": "新疆菜",
    "山东": "鲁菜",
    "河南": "豫菜",
    "北京": "京菜", "天津": "京菜", "河北": "京菜",
    "山西": "晋菜",
    "内蒙古": "蒙餐",
    "辽宁": "东北菜", "吉林": "东北菜", "黑龙江": "东北菜",
    "安徽": "徽菜",
    "福建": "闽菜",
    "江西": "赣菜",
    "湖北": "鄂菜",
    "广西": "桂菜",
    "海南": "琼菜",
    "西藏": "藏餐",
    "台湾": "台菜",
}

# 省名匹配不到时按城市名兜底（县市级地点）
CITY_CUISINE = {
    "兰州": "西北菜", "张掖": "西北菜", "肃南": "西北菜", "天水": "西北菜",
    "德令哈": "西北菜", "格尔木": "西北菜", "海西州": "西北菜", "景泰": "西北菜",
    "奇台": "新疆菜", "伊犁": "新疆菜", "昭苏": "新疆菜",
    "西盟": "云贵菜", "西双版纳": "云贵菜", "大理": "云贵菜",
    "香格里拉": "云贵菜", "虎跳峡": "云贵菜", "榕江": "云贵菜", "荔波": "云贵菜",
    "韶关": "粤菜", "顺德": "粤菜", "珠海": "粤菜", "香港": "粤菜", "龙南": "赣菜",
    "兰溪": "江浙菜", "婺源": "赣菜", "南平": "闽菜", "资兴": "川湘菜",
    "德清": "江浙菜", "宿迁": "江浙菜", "马鞍山": "徽菜", "滁州": "徽菜",
    "淮北": "徽菜", "开封": "豫菜", "日照": "鲁菜", "沙县": "闽菜",
    "金城江": "桂菜", "可可西里": "西北菜", "华州": "西北菜",
    "上海": "江浙菜", "苏州": "江浙菜", "扬州": "江浙菜", "徐州": "江浙菜", "连云港": "江浙菜",
    "金华": "江浙菜", "兰溪": "江浙菜", "仙居": "江浙菜", "德清": "江浙菜",
    "婺源": "赣菜", "日照": "鲁菜", "枣庄": "鲁菜", "巴彦淖尔": "蒙餐",
    "兰州": "西北菜", "格尔木": "西北菜", "张掖": "西北菜", "景泰": "西北菜",
    "喀什": "新疆菜", "库车": "新疆菜", "特克斯": "新疆菜", "昭苏": "新疆菜",
    "伊犁": "新疆菜", "乌鲁木齐": "新疆菜",
    "西双版纳": "云贵菜", "瑞丽": "云贵菜", "腾冲": "云贵菜",
    "澳门": "粤菜", "韶关": "粤菜",

    "上海": "江浙菜",
    "成都": "川湘菜",
    "兰州": "西北菜",
    "西双版纳": "云贵菜",
    "金华": "江浙菜",
    "香格里拉": "云贵菜",
    "伊犁": "新疆菜",
    "喀什": "新疆菜",
    "宜昌": "鄂菜",
    "瑞丽": "云贵菜",
    "大理": "云贵菜",
    "腾冲": "云贵菜",
    "厦门": "闽菜",
    "尤溪": "闽菜",
    "格尔木": "西北菜",
    "西宁": "西北菜",
    "恩施": "鄂菜",
    "杭州": "江浙菜",
    "金城江": "桂菜",
    "兰溪": "江浙菜",
    "南平": "闽菜",
    "库车": "新疆菜",
    "张掖": "西北菜",
    "徐州": "江浙菜",
    "扬州": "江浙菜",
    "枣庄": "鲁菜",
    "沙县": "闽菜",
    "特克斯": "新疆菜",
    "珠海": "粤菜",
    "龙南": "赣菜",
    "上饶": "赣菜",
    "临海": "江浙菜",
    "乌鲁木齐": "新疆菜",
    "天水": "西北菜",
    "巴彦淖尔": "蒙餐",
    "开封": "豫菜",
    "德令哈": "西北菜",
    "昭苏": "新疆菜",
    "洛阳": "豫菜",
    "淮北": "徽菜",
    "潮州": "粤菜",
    "西安": "西北菜",
    "铜陵": "徽菜",
    "长寿": "川湘菜",
    "长汀": "闽菜",
    "马鞍山": "徽菜",
    "万州": "川湘菜",
    "东山": "闽菜",
    "丽江": "云贵菜",
    "义乌": "江浙菜",
    "仙居": "江浙菜",
    "华山": "西北菜",
    "华州": "西北菜",
    "婺源": "赣菜",
    "宣恩": "鄂菜",
    "弋阳": "赣菜",
    "新余": "赣菜",
    "无锡": "江浙菜",
    "日照": "鲁菜",
    "昆明": "云贵菜",
    "景泰": "西北菜",
    "桐城": "徽菜",
    "河源": "粤菜",
    "漳州": "闽菜",
    "良渚": "江浙菜",
    "虎跳峡": "云贵菜",
    "贵阳": "云贵菜",
    "资兴": "川湘菜",
    "连云港": "江浙菜",
    "郑州": "豫菜",
    "韶关": "粤菜",
}


def cuisine_for(city, name: str, place_province: str = "") -> str:
    province = str((city or {}).get("province") or "")
    if not province:
        province = str(place_province or "")
    province = (province.replace("维吾尔自治区", "").replace("壮族自治区", "")
                .replace("回族自治区", "").replace("自治区", "")
                .replace("特别行政区", "").replace("省", "").replace("市", ""))
    if province in CUISINE_BY_PROVINCE:
        return CUISINE_BY_PROVINCE[province]
    return CITY_CUISINE.get(name, "其他")


def load_cities(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def match_city(name: str, cities: list[dict]) -> dict | None:
    by_name = {city["name"]: city for city in cities}
    if name in by_name:
        return by_name[name]
    alias = CITY_ALIASES.get(name)
    if alias and alias in by_name:
        return by_name[alias]
    hits = [city for city in cities if name in city["name"] or city["name"] in name]
    if len(hits) == 1:
        return hits[0]
    return None

def place_id(name: str) -> str:
    return "p" + hashlib.sha1(name.encode("utf-8")).hexdigest()[:7]


def walk_photos(photo_root: str) -> list[str]:
    found = []
    for base, dirs, files in os.walk(photo_root):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        for name in sorted(files):
            if name.startswith(".") or not name.lower().endswith(IMAGE_SUFFIXES):
                continue
            found.append(os.path.relpath(os.path.join(base, name), photo_root).replace(os.sep, "/"))
    return found


def load_places(path: str) -> list[dict]:
    with open(path, encoding="utf-8") as handle:
        data = json.load(handle)
    if isinstance(data, list):
        entries = data
    else:
        entries = data.get("places", [])
    places = []
    seen = set()
    for entry in entries:
        name = str(entry.get("name", "")).strip()
        if not name:
            continue
        if name in seen:
            print(f"  ! 地点重名，已跳过：{name}")
            continue
        seen.add(name)
        photos = []
        for item in entry.get("photos", []):
            rel = str(item).replace("\\", "/").lstrip("/")
            if rel not in photos:
                photos.append(rel)
        places.append({
            "name": name,
            "province": str(entry.get("province") or "").strip(),
            "region": str(entry.get("region") or "").strip(),
            "lat": entry.get("lat"),
            "lng": entry.get("lng"),
            "emoji": str(entry.get("emoji") or "").strip(),
            "photos": photos,
        })
    excluded = {str(item).replace("\\", "/").lstrip("/") for item in data.get("excluded", [])} if isinstance(data, dict) else set()
    return places, excluded


def main() -> int:
    parser = argparse.ArgumentParser(description="按地点生成照片相册")
    parser.add_argument("--photo", default=os.path.join(ROOT, "photo"), help="原图目录")
    parser.add_argument("--places", default=os.path.join(ROOT, "places.json"), help="地点清单")
    parser.add_argument("--out", default=ROOT, help="输出目录")
    parser.add_argument("--force", action="store_true", help="忽略缓存，重压所有照片")
    args = parser.parse_args()

    photo_root = os.path.abspath(args.photo)
    out_root = os.path.abspath(args.out)
    if not os.path.isdir(photo_root):
        print(f"找不到照片目录：{photo_root}")
        return 1
    if not os.path.exists(args.places):
        print(f"找不到地点清单：{args.places}\n先用 tools/tag.html 标注，导出到项目根目录。")
        return 1

    on_disk = walk_photos(photo_root)
    on_disk_set = set(on_disk)
    places, excluded = load_places(args.places)
    cities = load_cities(os.path.join(out_root, "data", "cities.json"))

    with open(args.places, encoding="utf-8") as handle:
        raw_config = json.load(handle)
    edits = {str(key): value for key, value in (raw_config.get("edits") or {}).items()}
    cuisines = {str(key): str(value).strip() for key, value in (raw_config.get("cuisines") or {}).items()}
    tags_by_rel = {str(key): [str(tag) for tag in (value or [])] for key, value in (raw_config.get("tags") or {}).items()}
    covers = raw_config.get("covers") or {}
    dishes = {str(key): str(value).strip() for key, value in (raw_config.get("dishes") or {}).items()}
    date_overrides = {rel: datetime.strptime(str(value)[:16], "%Y-%m-%d %H:%M")
                      for rel, value in (raw_config.get("dates") or {}).items()
                      if str(value).strip()}

    assigned: set[str] = set()
    output: list[dict] = []
    missing: list[str] = []
    used_dirs: set[str] = set()
    total = 0

    for place in places:
        name = place["name"]
        pid = place_id(name)
        used_dirs.add(pid)
        items = []
        for rel in place["photos"]:
            if rel in excluded:
                continue
            if rel not in on_disk_set:
                missing.append(rel)
                continue
            src = os.path.join(photo_root, rel.replace("/", os.sep))
            exif_dt = exif_datetime(src)
            override = date_overrides.get(rel)
            dt = override or exif_dt or taken_at(src)
            items.append({"rel": rel, "src": src, "dt": dt, "exact": bool(exif_dt)})
        if not items:
            print(f"  - {name}：没有照片，跳过")
            continue
        items.sort(key=lambda item: (item["dt"], item["rel"]))

        photos = []
        for index, item in enumerate(items, start=1):
            stem = f"{index:03d}.jpg"
            dst = os.path.join(out_root, "assets", "photos", pid, stem)
            thumb_dst = os.path.join(out_root, "assets", "photos", pid, "t", stem)
            edit = edits.get(item["rel"])
            width, height = optimize(item["src"], dst, MAX_EDGE, QUALITY, args.force, edit)
            tw, th = optimize(item["src"], thumb_dst, THUMB_EDGE, THUMB_QUALITY, args.force, edit)
            with Image.open(thumb_dst) as preview:
                color = average_color(preview)
            photo = {
                "src": f"assets/photos/{pid}/{stem}",
                "thumb": f"assets/photos/{pid}/t/{stem}",
                "w": width,
                "h": height,
                "tw": tw,
                "th": th,
                "aspect": round(width / height, 4),
                "color": color,
                "dish": dishes.get(item["rel"], ""),
                "tags": tags_by_rel.get(item["rel"], []),
                "dt": item["dt"].strftime("%Y-%m-%d %H:%M"),
                "date": item["dt"].strftime("%Y-%m-%d"),
                "dt_exact": item["exact"],
            }
            photos.append(photo)
            assigned.add(item["rel"])

        matched_city = match_city(name, cities)
        cuisine = cuisines.get(name) or cuisine_for(matched_city, name, place.get("province") or "")
        buckets: dict[str, list[int]] = {}
        for photo_index, photo in enumerate(photos):
            dish = photo["dish"]
            if dish:
                buckets.setdefault(dish, []).append(photo_index)
        albums = []
        cover_map = covers.get(name) or {}
        for dish, indexes in buckets.items():
            chosen = cover_map.get(dish)
            rels = [items[i]["rel"] for i in indexes]
            if chosen and chosen in rels:
                indexes = sorted(indexes, key=lambda i: 0 if items[i]["rel"] == chosen else 1)
            album_tags = []
            for photo_index in indexes:
                for tag in photos[photo_index].get("tags", []):
                    if tag not in album_tags:
                        album_tags.append(tag)
            albums.append({"dish": dish, "cuisine": cuisine, "tags": album_tags, "photos": indexes, "emoji": ALBUM_EMOJI.get(dish, "")})
        output.append({
            "id": name,
            "name": name,
            "province": place["province"],
            "region": place["region"],
            "lat": place["lat"],
            "lng": place["lng"],
            "count": len(photos),
            "first": photos[0]["date"],
            "last": photos[-1]["date"],
            "photos": photos,
            "city": matched_city,
            "cuisine": cuisine,
            "albums": albums,
            "emoji": (place.get("emoji") or "").strip()
            or DEFAULT_EMOJI.get(name)
            or auto_emoji(name, matched_city, [photo["color"] for photo in photos]),
        })
        total += len(photos)
        span = photos[0]["date"][:7].replace("-", ".") + "—" + photos[-1]["date"][:7].replace("-", ".")
        flag = "" if isinstance(place["lat"], (int, float)) else "  (缺坐标!)"
        print(f"  · {name:<8} {len(photos):3d} 张  {span}{flag}")

    orphans = [rel for rel in on_disk if rel not in assigned and rel not in excluded]

    payload = {
        "total": total,
        "places": output,
        "unassigned": len(orphans),
    }
    data_dir = os.path.join(out_root, "data")
    os.makedirs(data_dir, exist_ok=True)
    with open(os.path.join(data_dir, "places.js"), "w", encoding="utf-8") as handle:
        handle.write("window.FOOTPRINT=")
        json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
        handle.write(";\n")

    tools_dir = os.path.join(out_root, "tools")
    os.makedirs(tools_dir, exist_ok=True)
    source_photos = {place["name"]: place["photos"] for place in places}
    all_dates = raw_config.get("dates") or {}
    seed = [{"name": item["name"], "province": item["province"], "lat": item["lat"], "lng": item["lng"],
             "photos": source_photos.get(item["name"], []),
             "emoji": item["emoji"],
             "cuisine": item["cuisine"],
             "covers": covers.get(item["name"], {}),
             "tags": {rel: tags_by_rel.get(rel, []) for rel in source_photos.get(item["name"], []) if tags_by_rel.get(rel)},
             "dishes": {rel: dishes[rel] for rel in source_photos.get(item["name"], []) if rel in dishes},
             "dates": {rel: value for rel, value in all_dates.items()
                       if rel in source_photos.get(item["name"], [])}}
            for item in output]
    with open(os.path.join(tools_dir, "seed.js"), "w", encoding="utf-8") as handle:
        handle.write("window.SAVED_AT=")
        json.dump(datetime.now().strftime("%Y-%m-%d %H:%M"), handle)
        handle.write(";\n")
        handle.write("window.SAVED_PLACES=")
        json.dump(seed, handle, ensure_ascii=False, separators=(",", ":"))
        handle.write(";\n")

    custom = sum(1 for p in places if p.get("emoji"))
    print(f"\n{len(output)} 个地点 · {total} 张照片")
    cups = sum(len(item["albums"]) for item in output)
    cuisines = sorted({item["cuisine"] for item in output})
    if cups:
        print(f"  {cups} 个相册 · 菜系：" + " / ".join(cuisines))
    if custom:
        print(f"  其中 {custom} 个地点用了 places.json 里指定的 emoji")
    if edits:
        print(f"  {len(edits)} 张照片套用了修图参数（裁剪/亮度/对比度/饱和度）")
    named = sum(1 for item in output for photo in item["photos"] if photo["dish"])
    if named:
        print(f"  {named} 张照片有菜名")
    if excluded:
        print(f"  另有 {len(excluded)} 张已标记为移出，跳过")

    # 清掉改名后残留的旧目录（只动 assets/photos/pXXXXXXX 这种构建产物）
    used = used_dirs
    photos_root = os.path.join(out_root, "assets", "photos")
    pruned = 0
    if os.path.isdir(photos_root):
        for name in os.listdir(photos_root):
            if name in used or not re.fullmatch(r"p[0-9a-f]{7}", name):
                continue
            shutil.rmtree(os.path.join(photos_root, name), ignore_errors=True)
            pruned += 1
        if pruned:
            print(f"  清掉 {pruned} 个不再使用的地点目录")

    if missing:
        print(f"! {len(missing)} 个登记的照片在 photo/ 里找不到，例如：{', '.join(missing[:3])}")
    if orphans:
        print(f"! {len(orphans)} 张照片还没有归属，例如：{', '.join(orphans[:3])}")
        print("  打开 tools/tag.html 拖入 photo 文件夹，标注后导出 places.json 再跑一次。")
    return 0


if __name__ == "__main__":
    sys.exit(main())




