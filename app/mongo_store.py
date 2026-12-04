"""MongoDB-backed marketplace persistence.

MongoDB Atlas is the system of record. IDs remain monotonically increasing integers so
existing HTTP routes and links keep their shape. Order items are embedded in each order.
"""
from datetime import datetime
import re
import time
from functools import lru_cache

from pymongo import ASCENDING, DESCENDING, MongoClient, ReturnDocument
from pymongo.errors import DuplicateKeyError

from . import config
from .textutil import stem


class OrderError(ValueError):
    pass


class StockError(OrderError):
    pass


class DuplicateError(ValueError):
    pass


def _now():
    return datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")


@lru_cache(maxsize=1)
def _client():
    uri = config.MONGODB_URI
    if not uri:
        raise RuntimeError("MONGODB_URI is required. Configure a MongoDB Atlas connection string.")
    return MongoClient(uri, appname="Harit", serverSelectionTimeoutMS=8000, connectTimeoutMS=8000,
                       retryWrites=True, tz_aware=False)


def _db():
    return _client()[config.MONGODB_DATABASE]


def _c(name):
    return _db()[name]


def _doc(value):
    if value is None:
        return None
    d = dict(value)
    d["id"] = d.pop("_id")
    return d


def _docs(cursor):
    return [_doc(x) for x in cursor]


def _next_id(name, session=None):
    counter = _c("counters").find_one_and_update(
        {"_id": name}, {"$inc": {"value": 1}}, upsert=True, return_document=ReturnDocument.AFTER,
        session=session)
    return counter["value"]


def init():
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    config.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    _client().admin.command("ping")
    indexes = {
        "users": [("phone", ASCENDING, True), ("role", ASCENDING, False), ("location", "2dsphere", False)],
        "sessions": [("user_id", ASCENDING, False), ("expires_at", ASCENDING, False)],
        "products": [("farmer_id", ASCENDING, False), ("active", ASCENDING, False), ("category", ASCENDING, False)],
        "orders": [("customer_id", ASCENDING, False), ("farmer_id", ASCENDING, False), ("status", ASCENDING, False)],
        "purchase_feedback": [("order_id", ASCENDING, True), ("customer_id", ASCENDING, False), ("farmer_id", ASCENDING, False)],
        "farmer_complaints": [("farmer_id", ASCENDING, False)],
        "product_likes": [("product_id", ASCENDING, False), ("user_id", ASCENDING, False)],
        "product_ratings": [("product_id", ASCENDING, False), ("user_id", ASCENDING, False)],
        "pincodes": [("pincode", ASCENDING, True)],
        "categories": [("name", ASCENDING, True), ("sort_order", ASCENDING, False)],
        "admin_sessions": [("expires_at", ASCENDING, False)],
        "admin_log": [("created_at", DESCENDING, False)],
    }
    for collection, fields in indexes.items():
        for field, direction, unique in fields:
            _c(collection).create_index([(field, direction)], unique=unique)
    if _c("categories").count_documents({}) == 0:
        _c("categories").insert_many([{"_id": name, "name": name, "emoji": emoji, "sort_order": i,
                                        "created_at": _now()}
                                       for i, (name, emoji) in enumerate(config.DEFAULT_CATEGORIES)])
    for table in ("users", "products", "orders", "purchase_feedback", "farmer_complaints", "hero_slides", "admin_log", "chat_log"):
        top = _c(table).find_one(sort=[("_id", DESCENDING)])
        if top and isinstance(top.get("_id"), int):
            _c("counters").update_one({"_id": table}, {"$max": {"value": top["_id"]}}, upsert=True)


def ping():
    try:
        _client().admin.command("ping")
        return True
    except Exception:
        return False


# ------------------------------------------------------------------ users and sessions
def create_user(role, name, phone, pw_hash, farm_name, area, address, pincode, lat, lng):
    uid = _next_id("users")
    try:
        _c("users").insert_one({"_id": uid, "role": role, "name": name, "phone": phone, "pw_hash": pw_hash,
            "farm_name": farm_name, "area": area, "address": address, "pincode": pincode, "lat": lat, "lng": lng,
            "photo": "", "story": "", "years_farming": 0, "blocked": False,
            "location": {"type": "Point", "coordinates": [float(lng), float(lat)]} if lat is not None and lng is not None else None,
            "created_at": _now()})
    except DuplicateKeyError as e:
        raise DuplicateError("Phone number already registered.") from e
    return uid


def user_by_phone(phone):
    return _doc(_c("users").find_one({"phone": phone}))


def user_by_id(uid):
    return _doc(_c("users").find_one({"_id": int(uid)}))


def update_user(uid, **fields):
    allowed = {"name", "farm_name", "area", "address", "pincode", "lat", "lng", "photo", "story", "years_farming"}
    fields = {k: v for k, v in fields.items() if k in allowed}
    if not fields:
        return
    current = _c("users").find_one({"_id": int(uid)}, {"lat": 1, "lng": 1}) or {}
    lat, lng = fields.get("lat", current.get("lat")), fields.get("lng", current.get("lng"))
    if lat is not None and lng is not None:
        fields["location"] = {"type": "Point", "coordinates": [float(lng), float(lat)]}
    elif "lat" in fields or "lng" in fields:
        fields["location"] = None
    _c("users").update_one({"_id": int(uid)}, {"$set": fields})


def create_session(uid, token_hash, ttl_days):
    _c("sessions").insert_one({"_id": token_hash, "user_id": int(uid), "expires_at": time.time() + ttl_days * 86400})


def user_by_token_hash(token_hash):
    s = _c("sessions").find_one({"_id": token_hash, "expires_at": {"$gt": time.time()}})
    return user_by_id(s["user_id"]) if s else None


def delete_session(token_hash):
    _c("sessions").delete_one({"_id": token_hash})


def purge_sessions():
    _c("sessions").delete_many({"expires_at": {"$lte": time.time()}})


# ------------------------------------------------------------------ farms and products
def farms():
    return [{"id": u["_id"], "name": u.get("farm_name") or u["name"], "area": u.get("area", ""),
             "pincode": u.get("pincode", ""), "lat": u.get("lat"), "lng": u.get("lng")}
            for u in _c("users").find({"role": "farmer", "lat": {"$ne": None}, "lng": {"$ne": None},
                                        "blocked": {"$ne": True}}).sort("_id", ASCENDING)]


def product_counts():
    counts = {}
    for row in _c("products").aggregate([{"$match": {"active": True, "qty": {"$gt": 0}}},
                                          {"$group": {"_id": "$farmer_id", "n": {"$sum": 1}}}]):
        counts[row["_id"]] = row["n"]
    return counts


def _product_doc(p):
    if not p:
        return None
    d = _doc(p)
    farmer = _c("users").find_one({"_id": p["farmer_id"]}) or {}
    ratings = list(_c("product_ratings").find({"product_id": p["_id"]}, {"rating": 1, "_id": 0}))
    d.update({"organic": bool(p.get("organic")), "active": bool(p.get("active")),
              "farm_id": p["farmer_id"], "farm": farmer.get("farm_name") or farmer.get("name", ""),
              "area": farmer.get("area", ""), "pincode": farmer.get("pincode", ""),
              "lat": farmer.get("lat"), "lng": farmer.get("lng"), "farmer_photo": farmer.get("photo", ""),
              "farmer_story": farmer.get("story", ""), "years_farming": farmer.get("years_farming", 0),
              "rating": round(sum(x["rating"] for x in ratings) / len(ratings), 1) if ratings else None,
              "rating_count": len(ratings), "like_count": _c("product_likes").count_documents({"product_id": p["_id"]})})
    return d


def products(farmer_id=None, q=None, category=None, available_only=True):
    filt = {}
    if available_only:
        filt.update({"active": True, "qty": {"$gt": 0}})
    if farmer_id:
        filt["farmer_id"] = int(farmer_id)
    if category:
        filt["category"] = category
    rows = [_product_doc(p) for p in _c("products").find(filt).sort("_id", DESCENDING)]
    terms = (q or "").lower().split()[:5]
    if terms:
        users = {u["_id"]: u for u in _c("users").find({}, {"farm_name": 1, "name": 1, "area": 1, "pincode": 1})}
        def match(p):
            u = users.get(p["farmer_id"], {})
            hay = " ".join(str(x or "").lower() for x in (p.get("name"), p.get("category"), p.get("farm"), p.get("area"), p.get("pincode"), u.get("name")))
            return all(any(w in hay or stem(w) in hay for w in (term,)) for term in terms)
        rows = [p for p in rows if match(p)]
    return rows


def my_products(farmer_id):
    return [_product_doc(p) for p in _c("products").find({"farmer_id": int(farmer_id)}).sort("_id", DESCENDING)]


def get_product(pid):
    return _product_doc(_c("products").find_one({"_id": int(pid)}))


def product_user_flags(product_ids, user_id=None):
    ids = [int(x) for x in product_ids]
    out = {pid: {"liked": False, "my_rating": None} for pid in ids}
    if not ids or user_id is None:
        return out
    for row in _c("product_likes").find({"product_id": {"$in": ids}, "user_id": int(user_id)}):
        out[row["product_id"]]["liked"] = True
    for row in _c("product_ratings").find({"product_id": {"$in": ids}, "user_id": int(user_id)}):
        out[row["product_id"]]["my_rating"] = row["rating"]
    return out


def toggle_like(pid, uid, liked):
    key = f"{int(pid)}:{int(uid)}"
    if liked:
        _c("product_likes").update_one({"_id": key}, {"$setOnInsert": {"product_id": int(pid), "user_id": int(uid), "created_at": _now()}}, upsert=True)
    else:
        _c("product_likes").delete_one({"_id": key})
    return _c("product_likes").count_documents({"product_id": int(pid)})


def rate_product(pid, uid, rating):
    key = f"{int(pid)}:{int(uid)}"
    _c("product_ratings").update_one({"_id": key}, {"$set": {"product_id": int(pid), "user_id": int(uid),
                "rating": int(rating), "created_at": _now()}}, upsert=True)
    rows = list(_c("product_ratings").find({"product_id": int(pid)}, {"rating": 1, "_id": 0}))
    return {"average": round(sum(x["rating"] for x in rows) / len(rows), 1), "count": len(rows)}


def farmer_cards():
    result = []
    for u in _c("users").find({"role": "farmer", "blocked": {"$ne": True}}).sort("_id", DESCENDING).limit(12):
        crops = sorted({p["category"] for p in _c("products").find({"farmer_id": u["_id"], "active": True}, {"category": 1})})
        result.append({"id": u["_id"], "name": u.get("farm_name") or u["name"], "farmer_name": u["name"],
                       "photo": u.get("photo", ""), "village": u.get("area", ""), "story": u.get("story", ""),
                       "years_farming": u.get("years_farming", 0), "crops": ", ".join(crops)})
    return result


def market_stats():
    farmers = list(_c("users").find({"role": "farmer", "blocked": {"$ne": True}}, {"area": 1}))
    return {"farmers": len(farmers), "villages": len({u.get("area", "") for u in farmers if u.get("area")}),
            "varieties": _c("products").count_documents({"active": True}),
            "deliveries": _c("orders").count_documents({"status": "delivered"})}


def hero_slides():
    return [_doc(s) for s in _c("hero_slides").find({"active": True}).sort("sort_order", ASCENDING)]


def add_hero_slide(path):
    sid = _next_id("hero_slides")
    order = _c("hero_slides").count_documents({})
    _c("hero_slides").insert_one({"_id": sid, "image": path, "active": True, "sort_order": order, "created_at": _now()})
    return sid


def admin_farmers_with_photos():
    return [{"id": u["_id"], "name": u.get("farm_name") or u["name"], "area": u.get("area", ""), "photo": u.get("photo", "")}
            for u in _c("users").find({"role": "farmer"}).sort("_id", DESCENDING)]


def set_farmer_photo(uid, path):
    r = _c("users").find_one_and_update({"_id": int(uid), "role": "farmer"}, {"$set": {"photo": path}},
                                         return_document=ReturnDocument.BEFORE)
    return r.get("photo", "") if r else None


def delete_hero_slide(slide_id):
    r = _c("hero_slides").find_one_and_delete({"_id": int(slide_id)})
    return r.get("image") if r else None


def add_product(farmer_id, name, category, price, unit, qty, organic, description, image):
    pid = _next_id("products")
    _c("products").insert_one({"_id": pid, "farmer_id": int(farmer_id), "name": name, "category": category,
        "price": float(price), "unit": unit, "qty": float(qty), "organic": bool(organic), "description": description,
        "image": image, "active": True, "created_at": _now(), "updated_at": _now()})
    return pid


def update_product(pid, farmer_id, **fields):
    allowed = {"name", "category", "price", "unit", "qty", "organic", "description", "image", "active"}
    fields = {k: v for k, v in fields.items() if k in allowed}
    if not fields:
        return True
    fields["updated_at"] = _now()
    return _c("products").update_one({"_id": int(pid), "farmer_id": int(farmer_id)}, {"$set": fields}).matched_count == 1


def delete_product(pid, farmer_id):
    r = _c("products").find_one_and_delete({"_id": int(pid), "farmer_id": int(farmer_id)})
    if not r:
        return None
    _c("product_likes").delete_many({"product_id": int(pid)})
    _c("product_ratings").delete_many({"product_id": int(pid)})
    return r.get("image", "")


# ------------------------------------------------------------------ orders, feedback and complaints
def _order_view(o):
    if not o:
        return None
    out = _doc(o)
    customer = _c("users").find_one({"_id": o["customer_id"]}) or {}
    farmer = _c("users").find_one({"_id": o["farmer_id"]}) or {}
    out.update({"customer_name": customer.get("name", ""), "customer_phone": customer.get("phone", ""),
                "farmer_name": farmer.get("name", ""), "farm_name": farmer.get("farm_name"),
                "farmer_phone": farmer.get("phone", ""), "farm_area": farmer.get("area", ""),
                "items": o.get("items", [])})
    return out


def create_orders(customer_id, items, address, pincode, note):
    """Place per-farmer orders while reserving inventory atomically (Atlas replica set required)."""
    normalized = [(int(pid), round(float(qty), 3)) for pid, qty in items]
    if any(qty <= 0 for _, qty in normalized):
        raise OrderError("Order quantities must be greater than zero.")

    def place(session):
        by_farmer = {}
        for pid, qty in normalized:
            p = _c("products").find_one({"_id": pid, "active": True, "qty": {"$gte": qty}}, session=session)
            if not p:
                current = _c("products").find_one({"_id": pid}, session=session)
                if not current or not current.get("active"):
                    raise OrderError("One of the products is no longer available.")
                raise StockError(f"Only {current.get('qty', 0):g} {current.get('unit', '')} of {current.get('name', 'product')} left.")
            changed = _c("products").update_one({"_id": pid, "active": True, "qty": {"$gte": qty}},
                [{"$set": {"qty": {"$round": [{"$subtract": ["$qty", qty]}, 3]}, "updated_at": _now()}}],
                session=session)
            if changed.modified_count != 1:
                raise StockError(f"Only {p['qty']:g} {p['unit']} of {p['name']} left.")
            by_farmer.setdefault(p["farmer_id"], []).append((p, qty))
        ids = []
        for fid, lines in by_farmer.items():
            total = round(sum(round(p["price"] * qty, 2) for p, qty in lines), 2)
            oid = _next_id("orders", session)
            order_items = [{"product_id": p["_id"], "name": p["name"], "unit": p["unit"],
                            "price": p["price"], "qty": qty, "line_total": round(p["price"] * qty, 2)}
                           for p, qty in lines]
            _c("orders").insert_one({"_id": oid, "customer_id": int(customer_id), "farmer_id": fid,
                "status": "placed", "total": total, "address": address, "pincode": pincode, "note": note,
                "otp_nonce": None, "otp_attempts": 0, "cancelled_by": None, "created_at": _now(),
                "updated_at": _now(), "delivered_at": None, "items": order_items}, session=session)
            ids.append(oid)
        return ids

    with _client().start_session() as session:
        return session.with_transaction(place)


def get_order(oid):
    return _order_view(_c("orders").find_one({"_id": int(oid)}))


def list_orders(role, uid):
    col = "farmer_id" if role == "farmer" else "customer_id"
    return [_order_view(o) for o in _c("orders").find({col: int(uid)}).sort("_id", DESCENDING).limit(200)]


def save_purchase_feedback(order_id, customer_id, rating, comment):
    order = _c("orders").find_one({"_id": int(order_id), "customer_id": int(customer_id)})
    if not order or order.get("status") != "delivered":
        return "ineligible"
    try:
        feedback_id = _next_id("purchase_feedback")
        _c("purchase_feedback").insert_one({"_id": feedback_id, "order_id": int(order_id),
            "customer_id": int(customer_id), "farmer_id": order["farmer_id"], "rating": int(rating),
            "comment": comment, "admin_reply": "", "created_at": _now(), "replied_at": None})
    except DuplicateKeyError:
        return "exists"
    return "ok"


def customer_feedback(customer_id):
    return [{**_doc(f), "order_id": f["order_id"]} for f in _c("purchase_feedback").find(
        {"customer_id": int(customer_id)}).sort("_id", DESCENDING)]


def farmer_feedback(farmer_id):
    result = []
    for f in _c("purchase_feedback").find({"farmer_id": int(farmer_id)}).sort("_id", DESCENDING):
        customer = _c("users").find_one({"_id": f["customer_id"]}) or {}
        result.append({**_doc(f), "customer_name": customer.get("name", "")})
    return result


def submit_complaint(farmer_id, subject, message):
    cid = _next_id("farmer_complaints")
    _c("farmer_complaints").insert_one({"_id": cid, "farmer_id": int(farmer_id), "subject": subject,
        "message": message, "admin_reply": "", "created_at": _now(), "replied_at": None})
    return cid


def farmer_complaints(farmer_id):
    return _docs(_c("farmer_complaints").find({"farmer_id": int(farmer_id)}).sort("_id", DESCENDING))


def admin_feedback():
    result = []
    for f in _c("purchase_feedback").find().sort("_id", DESCENDING):
        cu = _c("users").find_one({"_id": f["customer_id"]}) or {}
        fa = _c("users").find_one({"_id": f["farmer_id"]}) or {}
        result.append({**_doc(f), "customer_name": cu.get("name", ""), "farmer_name": fa.get("name", ""),
                       "farm_name": fa.get("farm_name")})
    return result


def admin_complaints():
    result = []
    for complaint in _c("farmer_complaints").find().sort("_id", DESCENDING):
        farmer = _c("users").find_one({"_id": complaint["farmer_id"]}) or {}
        result.append({**_doc(complaint), "farmer_name": farmer.get("name", ""),
                       "farm_name": farmer.get("farm_name")})
    return result


def reply_feedback(feedback_id, reply):
    return _c("purchase_feedback").update_one({"_id": int(feedback_id)},
        {"$set": {"admin_reply": reply, "replied_at": _now()}}).matched_count == 1


def reply_complaint(complaint_id, reply):
    return _c("farmer_complaints").update_one({"_id": int(complaint_id)},
        {"$set": {"admin_reply": reply, "replied_at": _now()}}).matched_count == 1


def delivered_units_sold():
    pipeline = [{"$match": {"status": "delivered"}}, {"$unwind": "$items"},
                {"$group": {"_id": None, "units": {"$sum": "$items.qty"}, "orders": {"$addToSet": "$_id"}}}]
    row = next(_c("orders").aggregate(pipeline), None)
    return {"units": row["units"] if row else 0, "orders": len(row["orders"]) if row else 0}


def transition(oid, who_col, who_id, allowed_from, to, **extra):
    if who_col not in ("farmer_id", "customer_id"):
        raise ValueError("Invalid order owner field")
    patch = {"status": to, "updated_at": _now(), **extra}
    if to == "delivered":
        patch["delivered_at"] = _now()
    return _c("orders").update_one({"_id": int(oid), who_col: int(who_id),
        "status": {"$in": list(allowed_from)}}, {"$set": patch}).modified_count == 1


def _cancel_order(oid, who_col, who_id, allowed_from, cancelled_by):
    if who_col not in ("farmer_id", "customer_id", "_id"):
        raise ValueError("Invalid order owner field")
    def cancel(session):
        order = _c("orders").find_one_and_update({"_id": int(oid), who_col: int(who_id),
            "status": {"$in": list(allowed_from)}}, {"$set": {"status": "cancelled", "cancelled_by": cancelled_by,
            "otp_nonce": None, "updated_at": _now()}}, return_document=ReturnDocument.BEFORE, session=session)
        if not order:
            return False
        for item in order.get("items", []):
            if item.get("product_id") is not None:
                _c("products").update_one({"_id": item["product_id"]},
                    [{"$set": {"qty": {"$round": [{"$add": ["$qty", item["qty"]]}, 3]}, "updated_at": _now()}}],
                    session=session)
        return True
    with _client().start_session() as session:
        return session.with_transaction(cancel)


def cancel_order(oid, who_col, who_id, allowed_from, cancelled_by):
    return _cancel_order(oid, who_col, who_id, allowed_from, cancelled_by)


def use_otp_attempt(oid, farmer_id):
    return _c("orders").update_one({"_id": int(oid), "farmer_id": int(farmer_id),
        "status": "out_for_delivery", "otp_attempts": {"$lt": config.OTP_MAX_ATTEMPTS}},
        {"$inc": {"otp_attempts": 1}}).modified_count == 1


# ------------------------------------------------------------------ pincode and chat data
def get_pincode(pin):
    row = _c("pincodes").find_one({"pincode": str(pin)})
    return _doc(row) if row else None


def set_pincode(pin, lat, lng, source):
    _c("pincodes").update_one({"pincode": str(pin)}, {"$set": {"lat": float(lat), "lng": float(lng),
        "n": 1, "source": source}}, upsert=True)


def learn_pincode(pin, lat, lng):
    pin = str(pin)
    row = get_pincode(pin)
    if row and row.get("source") == "farm":
        n = row["n"] + 1
        _c("pincodes").update_one({"pincode": pin, "source": "farm", "n": row["n"]}, {"$set": {
            "lat": (row["lat"] * row["n"] + float(lat)) / n,
            "lng": (row["lng"] * row["n"] + float(lng)) / n, "n": n}})
    else:
        set_pincode(pin, lat, lng, "farm")


def log_chat(question, answer, mode):
    cid = _next_id("chat_log")
    _c("chat_log").insert_one({"_id": cid, "ts": _now(), "question": question, "answer": answer, "mode": mode})


# ------------------------------------------------------------------ categories
def category_names():
    return [x["name"] for x in _c("categories").find({}, {"name": 1}).sort("sort_order", ASCENDING)]


def category_emojis():
    return {x["name"]: x["emoji"] for x in _c("categories").find({}, {"name": 1, "emoji": 1}) if x.get("emoji")}


def admin_categories():
    return [{"name": x["name"], "emoji": x.get("emoji", ""),
             "products": _c("products").count_documents({"category": x["name"]})}
            for x in _c("categories").find().sort("sort_order", ASCENDING)]


def add_category(name, emoji):
    order = _c("categories").count_documents({})
    _c("categories").insert_one({"_id": name, "name": name, "emoji": emoji,
        "sort_order": order, "created_at": _now()})


def set_category_emoji(name, emoji):
    return _c("categories").update_one({"_id": name}, {"$set": {"emoji": emoji}}).matched_count == 1


def delete_category(name):
    if not _c("categories").find_one({"_id": name}):
        return "missing"
    if _c("categories").count_documents({}) <= 1:
        return "last"
    if _c("products").find_one({"category": name}, {"_id": 1}):
        return "in_use"
    _c("categories").delete_one({"_id": name})
    return "ok"


# ------------------------------------------------------------------ admin identity and audit
def admin_pw_hash():
    row = _c("admin_auth").find_one({"_id": "primary"})
    return row.get("pw_hash") if row else None


def set_admin_pw_hash(pw_hash):
    _c("admin_auth").update_one({"_id": "primary"}, {"$set": {"pw_hash": pw_hash}}, upsert=True)
    _c("admin_sessions").delete_many({})


def create_admin_session(token_hash, ttl_seconds):
    _c("admin_sessions").delete_many({"expires_at": {"$lt": time.time()}})
    _c("admin_sessions").insert_one({"_id": token_hash, "expires_at": time.time() + ttl_seconds})


def admin_session_ok(token_hash):
    return _c("admin_sessions").find_one({"_id": token_hash, "expires_at": {"$gt": time.time()}}) is not None


def delete_admin_session(token_hash):
    _c("admin_sessions").delete_one({"_id": token_hash})


def log_admin(action, detail="", ip=""):
    lid = _next_id("admin_log")
    _c("admin_log").insert_one({"_id": lid, "ts": _now(), "created_at": _now(), "action": action,
        "detail": str(detail)[:300], "ip": ip})


def admin_log_rows(limit=100):
    return [{"ts": r.get("ts", r.get("created_at")), "action": r["action"], "detail": r.get("detail", ""), "ip": r.get("ip", "")}
            for r in _c("admin_log").find().sort("_id", DESCENDING).limit(max(0, int(limit)))]


def admin_stats():
    open_status = {"$in": ["placed", "accepted", "out_for_delivery"]}
    delivered = _c("orders").count_documents({"status": "delivered"})
    sales = sum(o.get("total", 0) for o in _c("orders").find({"status": "delivered"}, {"total": 1}))
    return {"farmers": _c("users").count_documents({"role": "farmer"}),
            "customers": _c("users").count_documents({"role": "customer"}),
            "blocked": _c("users").count_documents({"blocked": True}), "products": _c("products").count_documents({}),
            "orders": _c("orders").count_documents({}), "open_orders": _c("orders").count_documents({"status": open_status}),
            "delivered": delivered, "sales": round(sales, 2), "chats": _c("chat_log").count_documents({})}


def admin_users():
    fields = {"role": 1, "name": 1, "phone": 1, "farm_name": 1, "area": 1, "pincode": 1,
              "created_at": 1, "blocked": 1}
    return [_doc(u) for u in _c("users").find({}, fields).sort("_id", DESCENDING).limit(1000)]


def set_blocked(uid, value):
    row = _c("users").find_one_and_update({"_id": int(uid)}, {"$set": {"blocked": bool(value)}})
    if not row:
        return False
    if value:
        _c("sessions").delete_many({"user_id": int(uid)})
        if row.get("role") == "farmer":
            _c("products").update_many({"farmer_id": int(uid)}, {"$set": {"active": False}})
    return True


def admin_products():
    result = []
    for p in _c("products").find().sort("_id", DESCENDING).limit(1000):
        u = _c("users").find_one({"_id": p["farmer_id"]}) or {}
        result.append({"id": p["_id"], "name": p["name"], "category": p["category"], "price": p["price"],
            "unit": p["unit"], "qty": p["qty"], "active": p.get("active", True), "image": p.get("image", ""),
            "created_at": p.get("created_at"), "farm": u.get("farm_name") or u.get("name", ""),
            "farmer_phone": u.get("phone", ""), "farmer_blocked": u.get("blocked", False)})
    return result


def admin_set_product_active(pid, active):
    return _c("products").update_one({"_id": int(pid)}, {"$set": {"active": bool(active), "updated_at": _now()}}).matched_count == 1


def admin_delete_product(pid):
    r = _c("products").find_one_and_delete({"_id": int(pid)})
    if not r:
        return None
    _c("product_likes").delete_many({"product_id": int(pid)})
    _c("product_ratings").delete_many({"product_id": int(pid)})
    return r.get("image", "")


def admin_clear_product_image(pid):
    r = _c("products").find_one_and_update({"_id": int(pid)}, {"$set": {"image": "", "updated_at": _now()}},
        return_document=ReturnDocument.BEFORE)
    return r.get("image", "") if r else None


def admin_set_product_image(pid, path):
    r = _c("products").find_one_and_update({"_id": int(pid)}, {"$set": {"image": path, "updated_at": _now()}},
        return_document=ReturnDocument.BEFORE)
    return r.get("image", "") if r else None


def admin_image_rows():
    result = []
    for p in _c("products").find({"image": {"$ne": ""}}).sort("_id", DESCENDING):
        u = _c("users").find_one({"_id": p["farmer_id"]}) or {}
        result.append({"id": p["_id"], "name": p["name"], "image": p["image"], "farm": u.get("farm_name") or u.get("name", "")})
    return result


def referenced_images():
    refs = set()
    for collection, field in (("products", "image"), ("users", "photo"), ("hero_slides", "image")):
        for row in _c(collection).find({field: {"$ne": ""}}, {field: 1}):
            refs.add(row[field].rsplit("/", 1)[-1])
    return refs


def admin_orders(status=None):
    query = {"status": status} if status else {}
    return [_order_view(o) for o in _c("orders").find(query).sort("_id", DESCENDING).limit(300)]


def admin_cancel_order(oid):
    return _cancel_order(oid, "_id", int(oid), ("placed", "accepted", "out_for_delivery"), "admin")


def image_is_public(public_path):
    return any(_c(collection).find_one(query, {"_id": 1}) is not None for collection, query in (
        ("products", {"image": public_path, "active": True}), ("users", {"photo": public_path}),
        ("hero_slides", {"image": public_path, "active": True})))


def nearby_farm_distances(lat, lng, radius_km=50, limit=20):
    """Use Atlas geospatial indexing; returns IDs and straight-line distances in km."""
    point = {"type": "Point", "coordinates": [float(lng), float(lat)]}
    query = {"role": "farmer", "blocked": {"$ne": True}, "location": {
        "$near": {"$geometry": point, "$maxDistance": float(radius_km) * 1000 if radius_km else 20_000_000}}}
    rows = list(_c("users").find(query, {"location": 1}).limit(int(limit)))
    # Mongo returns nearest first. Haversine keeps output independent of server metadata.
    from .geo import haversine_km
    return {r["_id"]: haversine_km(float(lat), float(lng), r["location"]["coordinates"][1],
                                   r["location"]["coordinates"][0]) for r in rows}
