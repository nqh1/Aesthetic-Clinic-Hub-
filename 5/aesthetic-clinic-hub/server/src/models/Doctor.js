import mongoose from 'mongoose';
import { CLINIC_ROLES, DOCTOR_STATUSES, GENDERS, LANGUAGES } from '../constants/domain.js';
import { DATE_KEY, idField, jsonOptions, ref, Schema, subSchema, TIME_OF_DAY } from './helpers.js';

/**
 * Doctors (`doctors` + `doctor_clinic`), weekly availability
 * (`doctor_schedule`) and leave (`doctor_leave`). Schedules and leave are
 * separate collections: they are edited independently, queried by date for
 * availability, and a doctor can have a schedule at more than one clinic.
 */

const doctorSchema = new Schema(
  {
    _id: idField('doc'),
    userId: ref('User', { default: null }),
    name: { type: String, required: true, trim: true, minlength: 3, maxlength: 120 },
    title: { type: String, trim: true, maxlength: 120, default: '' },
    headline: { type: String, trim: true, maxlength: 160, default: '' },
    specialization: { type: String, required: true, trim: true, maxlength: 80 },
    gender: { type: String, enum: GENDERS, required: true },
    primaryClinicId: ref('Clinic', { default: null }),
    clinicIds: [ref('Clinic')],
    clinicRole: { type: String, enum: CLINIC_ROLES, default: 'doctor' },
    bio: { type: String, trim: true, maxlength: 400, default: '' },
    about: { type: String, trim: true, maxlength: 2000, default: '' },
    credentials: [{ type: String, trim: true, maxlength: 120 }],
    languages: [{ type: String, enum: LANGUAGES }],
    experienceYears: { type: Number, min: 0, max: 69, default: 0 },
    consultationFee: { type: Number, min: 0, max: 5000, default: 0 },
    badges: [{ type: String, trim: true, maxlength: 40 }],
    tags: [{ type: String, trim: true, maxlength: 60 }],
    scfhsLicense: { type: String, trim: true, maxlength: 40, default: null },
    photo: { type: String, trim: true, maxlength: 500, default: null },
    headshot: { type: String, trim: true, maxlength: 500, default: null },
    status: { type: String, enum: DOCTOR_STATUSES, default: 'pending' },
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

doctorSchema.index({ scfhsLicense: 1 }, { unique: true, partialFilterExpression: { scfhsLicense: { $type: 'string' } }, collation: { locale: 'en', strength: 2 } });
doctorSchema.index({ userId: 1 }, { unique: true, partialFilterExpression: { userId: { $type: 'string' } } });
doctorSchema.index({ clinicIds: 1, status: 1 });

const blockSchema = subSchema({
  dayOfWeek: { type: Number, min: 0, max: 6, required: true },
  start: { type: String, match: TIME_OF_DAY, required: true },
  end: { type: String, match: TIME_OF_DAY, required: true },
});

const doctorScheduleSchema = new Schema(
  {
    _id: idField('sch'),
    doctorId: ref('Doctor', { required: true }),
    clinicId: ref('Clinic', { required: true }),
    blocks: { type: [blockSchema], default: [] },
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

doctorScheduleSchema.index({ doctorId: 1, clinicId: 1 }, { unique: true });
doctorScheduleSchema.pre('validate', function validBlocks(next) {
  // CHECK(end_time > start_time) from the database design.
  this.blocks.forEach((block, index) => {
    if (block.end <= block.start) this.invalidate(`blocks.${index}.end`, 'Each working block must end after it starts.');
  });
  next();
});

const doctorLeaveSchema = new Schema(
  {
    _id: idField('leave'),
    doctorId: ref('Doctor', { required: true }),
    startDate: { type: String, match: DATE_KEY, required: true },
    endDate: { type: String, match: DATE_KEY, required: true },
    reason: { type: String, trim: true, maxlength: 120, default: '' },
  },
  { timestamps: true, toJSON: jsonOptions(), toObject: jsonOptions() },
);

doctorLeaveSchema.index({ doctorId: 1, startDate: 1, endDate: 1 });
doctorLeaveSchema.pre('validate', function validRange(next) {
  if (this.endDate < this.startDate) this.invalidate('endDate', 'Leave end date must be on or after the start date.');
  next();
});

export const Doctor = mongoose.models.Doctor ?? mongoose.model('Doctor', doctorSchema);
export const DoctorSchedule = mongoose.models.DoctorSchedule ?? mongoose.model('DoctorSchedule', doctorScheduleSchema);
export const DoctorLeave = mongoose.models.DoctorLeave ?? mongoose.model('DoctorLeave', doctorLeaveSchema);
