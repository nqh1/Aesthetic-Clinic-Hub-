import mongoose from 'mongoose';

const { Schema, Types } = mongoose;

/**
 * Documents use readable string ids — the same ids as the frontend seed data
 * ('dermaart', 'doc-reem-al-saud', 'apt-1001'…). That keeps references valid
 * while domains move from the mock database to the API one at a time (a mock
 * appointment and an API clinic must agree on 'dermaart'). New records get
 * `<prefix>-<ObjectId hex>`: unique, and time-ordered like an ObjectId.
 */
export const newId = (prefix) => `${prefix}-${new Types.ObjectId().toHexString()}`;

export const idField = (prefix) => ({ type: String, default: () => newId(prefix), trim: true, maxlength: 64 });

/** Reference to another collection's string id. */
export const ref = (model, options = {}) => ({ type: String, ref: model, trim: true, maxlength: 64, ...options });

export const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
export const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * JSON output for API responses: `id` instead of `_id`, no `__v`, and any
 * field listed in `hidden` removed (secrets never leave the server, even if
 * a query selected them by mistake).
 */
export function jsonOptions(hidden = []) {
  return {
    virtuals: true,
    versionKey: false,
    transform(_doc, ret) {
      ret.id = ret._id;
      delete ret._id;
      hidden.forEach((field) => delete ret[field]);
      return ret;
    },
  };
}

export const subSchema = (definition) => new Schema(definition, { _id: false });

export { Schema };
