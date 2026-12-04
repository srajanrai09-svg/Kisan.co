"""One-time import from the earlier SQLite database into MongoDB Atlas.

Run after setting MONGODB_URI and (optionally) LEGACY_SQLITE_PATH:
    python scripts/migrate_sqlite_to_mongo.py

The importer refuses to overwrite a non-empty Atlas marketplace. It never modifies
the SQLite source; upload files and the local RAG index remain filesystem assets.
"""
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app import config
from app import mongo_store as store


def rows(connection, table):
    if table not in {r[0] for r in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}:
        return []
    return [dict(row) for row in connection.execute(f'SELECT * FROM "{table}"')]


def docs_with_ids(records, id_key="id"):
    out = []
    for row in records:
        doc = dict(row)
        value = doc.pop(id_key, None)
        if value is not None:
            doc["_id"] = value
        yield doc


def write(collection, doc):
    store._c(collection).replace_one({"_id": doc["_id"]}, doc, upsert=True)


def main():
    source = Path(config.LEGACY_SQLITE_PATH)
    if not source.is_file():
        raise SystemExit(f"SQLite source not found: {source}. Set LEGACY_SQLITE_PATH to the old database.")
    if not config.MONGODB_URI:
        raise SystemExit("Set MONGODB_URI in your environment before running this importer.")

    store.init()
    collections = ("users", "sessions", "products", "orders", "purchase_feedback", "farmer_complaints",
                   "product_likes", "product_ratings", "pincodes", "admin_auth", "admin_sessions", "admin_log",
                   "chat_log", "hero_slides")
    resume = "--resume" in sys.argv[1:]
    if any(store._c(name).count_documents({}) for name in collections) and not resume:
        raise SystemExit("The Atlas database already has app data. Use a new empty database to avoid overwriting records.")

    connection = sqlite3.connect(f"file:{source.resolve().as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        data = {name: rows(connection, name) for name in (
            "users", "sessions", "products", "orders", "order_items", "purchase_feedback",
            "farmer_complaints", "product_likes", "product_ratings", "pincodes", "categories",
            "admin_auth", "admin_sessions", "admin_log", "chat_log", "hero_slides")}
    finally:
        connection.close()

    items_by_order = {}
    for item in data["order_items"]:
        items_by_order.setdefault(item["order_id"], []).append({k: item[k] for k in
            ("product_id", "name", "unit", "price", "qty", "line_total")})

    import_count = 0
    for row in data["users"]:
        doc = {k: v for k, v in row.items() if k != "id"}
        doc.update({"_id": row["id"], "blocked": bool(row.get("blocked", 0))})
        if doc.get("lat") is not None and doc.get("lng") is not None:
            doc["location"] = {"type": "Point", "coordinates": [float(doc["lng"]), float(doc["lat"])]}
        write("users", doc); import_count += 1

    for row in data["sessions"]:
        write("sessions", {"_id": row["token_hash"], "user_id": row["user_id"], "expires_at": row["expires_at"]}); import_count += 1
    for row in data["products"]:
        doc = {k: v for k, v in row.items() if k != "id"}
        doc.update({"_id": row["id"], "active": bool(row.get("active", 1)), "organic": bool(row.get("organic", 0))})
        write("products", doc); import_count += 1
    for row in data["orders"]:
        doc = {k: v for k, v in row.items() if k != "id"}
        doc.update({"_id": row["id"], "items": items_by_order.get(row["id"], [])})
        write("orders", doc); import_count += 1

    simple = (("purchase_feedback", "id"), ("farmer_complaints", "id"), ("pincodes", None),
              ("admin_log", "id"), ("chat_log", "id"), ("hero_slides", "id"))
    for collection, id_key in simple:
        for doc in docs_with_ids(data[collection], id_key) if id_key else data[collection]:
            doc = dict(doc)
            if collection == "pincodes":
                doc["_id"] = doc["pincode"]
            if collection == "admin_log":
                doc["created_at"] = doc.get("ts", "")
            if collection == "hero_slides":
                doc["active"] = bool(doc.get("active", 1))
            write(collection, doc); import_count += 1

    for row in data["product_likes"]:
        doc = dict(row); doc["_id"] = f"{row['product_id']}:{row['user_id']}"
        write("product_likes", doc); import_count += 1
    for row in data["product_ratings"]:
        doc = dict(row); doc["_id"] = f"{row['product_id']}:{row['user_id']}"
        write("product_ratings", doc); import_count += 1
    for i, row in enumerate(data["categories"]):
        store._c("categories").replace_one({"_id": row["name"]}, {**row, "_id": row["name"], "sort_order": i}, upsert=True)
        import_count += 1
    for row in data["admin_auth"]:
        store._c("admin_auth").replace_one({"_id": "primary"}, {"_id": "primary", "pw_hash": row["pw_hash"]}, upsert=True)
        import_count += 1
    for row in data["admin_sessions"]:
        write("admin_sessions", {"_id": row["token_hash"], "expires_at": row["expires_at"]}); import_count += 1

    for collection in ("users", "products", "orders", "purchase_feedback", "farmer_complaints", "admin_log", "chat_log", "hero_slides"):
        top = store._c(collection).find_one(sort=[("_id", -1)])
        if top and isinstance(top.get("_id"), int):
            store._c("counters").update_one({"_id": collection}, {"$max": {"value": top["_id"]}}, upsert=True)
    print(f"Imported {import_count} records into MongoDB database '{config.MONGODB_DATABASE}'.")
    print("The SQLite source was read-only and remains unchanged. Check the Atlas collections before deployment.")


if __name__ == "__main__":
    main()
