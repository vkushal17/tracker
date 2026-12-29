(() => {
  'use strict';

  const STORAGE_KEY = 'nocturne_planner_v1';
  const SYNC_CONFIG_KEY = 'nocturne_sync_v1';
  const DAY_START_HOUR = 5;
  const DAY_END_HOUR = 22;
  const RING_CIRCUMFERENCE = 2 * Math.PI * 26; // r=26 -> ~163.36
  const DAY_NAMES_SHORT = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const DAY_NAMES_FULL = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  const MONTH_SHORT = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const MONTH_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MOOD_LABELS = ['Rough', 'Low', 'Okay', 'Good', 'Great'];
  const ENERGY_LABELS = ['Empty', 'Low', 'Steady', 'High', 'Full'];
  const WHEEL_AXES = ['Body', 'Mind', 'Work', 'Money', 'Love', 'Family', 'Fun', 'Growth'];

  // ==================== DATE HELPERS ====================
  function formatDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function addDays(date, n) {
    const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    copy.setDate(copy.getDate() + n);
    return copy;
  }

  function getWeekStart(date) {
    const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = copy.getDay(); // 0=Sun..6=Sat
    const diff = day === 0 ? -6 : 1 - day; // Monday start
    copy.setDate(copy.getDate() + diff);
    return copy;
  }

  function diffDays(dateA, dateB) {
    const a = new Date(dateA.getFullYear(), dateA.getMonth(), dateA.getDate());
    const b = new Date(dateB.getFullYear(), dateB.getMonth(), dateB.getDate());
    return Math.round((b - a) / 86400000);
  }

  function formatHourLabel(hour, minute = 0) {
    const suffix = hour >= 12 ? 'pm' : 'am';
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    const minStr = minute > 0 ? `:${String(minute).padStart(2, '0')}` : '';
    return `${h12}${minStr}${suffix}`;
  }

  function formatBlockTimeRange(blk) {
    const startStr = formatHourLabel(blk.hour, blk.minute || 0);
    if (blk.endHour !== null && blk.endHour !== undefined) {
      return `${startStr}–${formatHourLabel(blk.endHour, blk.endMinute || 0)}`;
    }
    return startStr;
  }

  function getBlockDurationMinutes(blk) {
    if (blk.endHour === null || blk.endHour === undefined) return 30;
    const start = blk.hour * 60 + (blk.minute || 0);
    const end = blk.endHour * 60 + (blk.endMinute || 0);
    return Math.max(30, end - start);
  }

  function formatRepeatLabel(repeatDays) {
    if (!repeatDays || repeatDays.length === 0) return '';
    const unique = Array.from(new Set(repeatDays));
    if (unique.length === 7) return 'DAILY';
    const sorted = [...unique].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    if (sorted.length === 5 && sorted.join(',') === '1,2,3,4,5') return 'WEEKDAYS';
    if (sorted.length === 1) return `WEEKLY · ${DAY_NAMES_SHORT[sorted[0]]}`;
    return sorted.map((d) => DAY_NAMES_SHORT[d]).join(' ');
  }

  function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  // ==================== NATURAL LANGUAGE PARSER ====================
  function parseTimeToken(tokenStr) {
    const s = tokenStr.trim();
    const m12 = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    const m12c = !m12 ? s.match(/^(\d{1,2})(\d{2})\s*(am|pm)$/i) : null;
    const t12 = m12 || m12c;
    if (t12) {
      let h = parseInt(t12[1], 10);
      const min = t12[2] ? parseInt(t12[2], 10) : 0;
      const mer = t12[3].toLowerCase();
      if (mer === 'pm' && h < 12) h += 12;
      if (mer === 'am' && h === 12) h = 0;
      return { hour: h, minute: Math.min(59, Math.max(0, min)), hasMeridiem: mer };
    }
    const m24 = s.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (m24) {
      return { hour: parseInt(m24[1], 10), minute: parseInt(m24[2], 10), hasMeridiem: null };
    }
    const mCompact = s.match(/^((?:0[5-9]|1\d|2[0-3])(?:00|15|30|45)|(?:[5-9]|1[0-2])(?:15|30|45))$/);
    if (mCompact) {
      const d = mCompact[1];
      return {
        hour: parseInt(d.slice(0, d.length - 2), 10),
        minute: parseInt(d.slice(-2), 10),
        hasMeridiem: null,
      };
    }
    const mPlainHour = s.match(/^(\d{1,2})$/);
    if (mPlainHour) {
      const h = parseInt(mPlainHour[1], 10);
      if (h >= 1 && h <= 23) return { hour: h, minute: 0, hasMeridiem: null };
    }
    return null;
  }

  function parseNaturalInput(rawLine, refDate = new Date()) {
    let text = rawLine.trim();
    if (!text) return null;

    const dayMap = {
      sun: 0, sunday: 0,
      mon: 1, monday: 1,
      tue: 2, tues: 2, tuesday: 2,
      wed: 3, wednesday: 3,
      thu: 4, thur: 4, thurs: 4, thursday: 4,
      fri: 5, friday: 5,
      sat: 6, saturday: 6,
    };

    let hour = null;
    let minute = 0;
    let endHour = null;
    let endMinute = 0;
    let repeatDays = [];
    let repeatLabel = '';
    let targetDate = formatDateKey(refDate);
    let hasExplicitTimeOrDay = false;

    // 1. Check "every ..." or "weekly" recurring phrase
    const everyWeekMatch = text.match(/\b(every\s+week|weekly)\b/i);
    if (everyWeekMatch) {
      hasExplicitTimeOrDay = true;
      text = text.replace(everyWeekMatch[0], ' ');
      const dayRegex = /\b(sun|sunday|mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)\b/i;
      const dMatch = text.match(dayRegex);
      if (dMatch) {
        const wanted = dayMap[dMatch[1].toLowerCase()];
        repeatDays = [wanted];
        const curr = refDate.getDay();
        const delta = (wanted - curr + 7) % 7;
        targetDate = formatDateKey(addDays(refDate, delta));
        text = text.replace(dMatch[0], ' ');
      } else {
        repeatDays = [refDate.getDay()];
      }
      repeatLabel = formatRepeatLabel(repeatDays);
    }

    const everyMatch = repeatDays.length === 0
      ? text.match(/\bevery\s+((?:(?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat|day|weekday|weekdays|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:[\s,]+|$))+)/i)
      : null;
    if (everyMatch) {
      const phrase = everyMatch[1].toLowerCase();
      if (/\bday\b/.test(phrase)) {
        repeatDays = [0, 1, 2, 3, 4, 5, 6];
      } else if (/\bweekdays?\b/.test(phrase)) {
        repeatDays = [1, 2, 3, 4, 5];
      } else {
        const tokens = phrase.split(/[\s,]+/).filter(Boolean);
        const set = new Set();
        tokens.forEach((tok) => {
          if (dayMap[tok] !== undefined) set.add(dayMap[tok]);
        });
        if (set.size > 0) repeatDays = Array.from(set);
      }
      if (repeatDays.length > 0) {
        repeatLabel = formatRepeatLabel(repeatDays);
        hasExplicitTimeOrDay = true;
        text = text.replace(everyMatch[0], ' ');
      }
    }

    // 2. Check standalone day name (today, tomorrow, mon..sun)
    if (repeatDays.length === 0) {
      const dayRegex = /\b(today|tomorrow|sun|sunday|mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)\b/i;
      const dMatch = text.match(dayRegex);
      if (dMatch) {
        const tok = dMatch[1].toLowerCase();
        hasExplicitTimeOrDay = true;
        if (tok === 'today') {
          targetDate = formatDateKey(refDate);
        } else if (tok === 'tomorrow') {
          targetDate = formatDateKey(addDays(refDate, 1));
        } else {
          const wanted = dayMap[tok];
          const curr = refDate.getDay();
          let delta = (wanted - curr + 7) % 7;
          targetDate = formatDateKey(addDays(refDate, delta));
        }
        text = text.replace(dMatch[0], ' ');
      }
    }

    // 3. Check time range (e.g. 530 - 630, 5:30am to 7am, 2-3:30pm) or single time
    const timeUnit = '(?:\\d{1,2}(?::\\d{2}|\\d{2})?\\s*(?:am|pm)|[01]?\\d:[0-5]\\d|2[0-3]:[0-5]\\d|(?:0[5-9]|1\\d|2[0-3])(?:00|15|30|45)|(?:[5-9]|1[0-2])(?:15|30|45))';
    const rangeRegex = new RegExp(`(?:^|\\s)(${timeUnit})\\s*(?:-|–|—|to)\\s*(${timeUnit}|\\d{1,2}\\s*(?:am|pm)?)(?=\\s|$)`, 'i');
    const rangeMatch = text.match(rangeRegex);

    if (rangeMatch) {
      const sTok = parseTimeToken(rangeMatch[1]);
      const eTok = parseTimeToken(rangeMatch[2]);
      if (sTok && eTok) {
        if (!sTok.hasMeridiem && eTok.hasMeridiem === 'pm' && sTok.hour < 12 && sTok.hour <= eTok.hour - 12) {
          sTok.hour += 12;
        } else if (sTok.hasMeridiem === 'pm' && !eTok.hasMeridiem && eTok.hour < 12) {
          eTok.hour += 12;
        } else if (!sTok.hasMeridiem && !eTok.hasMeridiem && eTok.hour < sTok.hour && eTok.hour < 12) {
          eTok.hour += 12;
        }
        hour = Math.max(DAY_START_HOUR, Math.min(DAY_END_HOUR, sTok.hour));
        minute = sTok.minute;
        const startMins = hour * 60 + minute;
        let endMins = Math.max(startMins + 15, Math.min((DAY_END_HOUR + 1) * 60, eTok.hour * 60 + eTok.minute));
        endHour = Math.floor(endMins / 60);
        endMinute = endMins % 60;
        hasExplicitTimeOrDay = true;
        text = text.replace(rangeMatch[0], ' ');
      }
    }

    if (hour === null) {
      const singleRegex = new RegExp(`(?:^|\\s)(${timeUnit})(?=\\s|$)`, 'i');
      const sMatch = text.match(singleRegex);
      if (sMatch) {
        const sTok = parseTimeToken(sMatch[1]);
        if (sTok) {
          hour = Math.max(DAY_START_HOUR, Math.min(DAY_END_HOUR, sTok.hour));
          minute = sTok.minute;
          hasExplicitTimeOrDay = true;
          text = text.replace(sMatch[1], ' ');
        }
      }
    }

    const cleanTitle = text.replace(/\s+/g, ' ').replace(/^[,\-–—\s]+|[,\-–—\s]+$/g, '');
    if (!cleanTitle) return null;
    const titled = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);

    if (hasExplicitTimeOrDay) {
      return {
        kind: 'schedule',
        item: {
          id: uid('blk'),
          title: titled,
          date: targetDate,
          hour: hour !== null ? hour : 9,
          minute,
          endHour,
          endMinute,
          repeatDays,
          repeatLabel,
          doneDates: {},
        },
      };
    }

    return {
      kind: 'inbox',
      item: {
        id: uid('tsk'),
        text: titled,
        tag: 'TODAY',
        done: false,
      },
    };
  }

  // ==================== DEFAULT & DEMO DATA ====================
  function makeExercise(name, category, sets, reps, restSec, cue) {
    return {
      id: uid('ex'),
      name,
      category,
      sets,
      reps,
      restSec,
      cue,
      completedSets: Array(sets).fill(false),
      load: '',
    };
  }

  function createDefaultTraining() {
    const todayIdx = (new Date().getDay() + 6) % 7; // Mon=0 .. Sun=6
    const currentWeekKey = formatDateKey(getWeekStart(new Date()));
    return {
      selectedDayIndex: todayIdx,
      historyFilter: 'all',
      metrics: {
        weightKg: 58.0,
        pullupsMax: 6,
        plankSec: 60,
        rideKm: 18,
      },
      plan: [
        {
          key: 'mon',
          dayNum: 1,
          short: 'MON',
          type: 'gym',
          title: 'Back Width, Posture & Core',
          shortFocus: 'Back Width + Core',
          duration: '95–110 min',
          defaultMin: 95,
          weekKey: currentWeekKey,
          warmup: '10m: 3×20s dead hangs, band pull-aparts, scapular pull-ups, thoracic twists.',
          cooldown: '10m: Lat doorway stretch, child’s pose, deep nasal decompression.',
          exercises: [
            makeExercise('Pull-Ups (or Assisted / 4s Negatives)', 'BACK', 4, '6–10', 120, 'Chest toward bar, elbows down to hips — stop 1–2 reps before failure.'),
            makeExercise('Wide-Grip Lat Pulldown', 'BACK', 4, '12–15', 90, 'Light-moderate weight, 3-second lowering phase for lat definition.'),
            makeExercise('Seated Cable Row (Neutral Grip)', 'BACK', 4, '12–15', 90, 'Tall spine, pause 1s squeezing shoulder blades together.'),
            makeExercise('Single-Arm Dumbbell Row', 'BACK', 3, '12 / side', 90, 'Brace on bench, pull toward hip pocket — no torso twisting.'),
            makeExercise('Straight-Arm Rope Pulldown', 'BACK', 3, '15', 90, 'Keep arms long, carve out outer lats without heavy loading.'),
            makeExercise('Cable Face Pulls', 'BACK', 3, '15–20', 90, 'Pull to forehead with external rotation for crisp upper-back posture.'),
            makeExercise('Hanging Knee / Leg Raises', 'CORE', 4, '12–15', 90, 'Curl pelvis up slowly; zero swinging.'),
            makeExercise('Hollow Body Hold', 'CORE', 3, '35–45s', 90, 'Press lower back flat into the mat; Bruce Lee-style midline tension.'),
          ],
        },
        {
          key: 'tue',
          dayNum: 2,
          short: 'TUE',
          type: 'gym',
          title: 'Chest, Shoulders & Obliques',
          shortFocus: 'Push + Obliques',
          duration: '90–105 min',
          defaultMin: 95,
          weekKey: currentWeekKey,
          warmup: '10m: Arm circles, band dislocations, scapular push-ups, 2 light warm-up sets.',
          cooldown: '10m: Chest doorway stretch, sleeper shoulder stretch, slow breathing.',
          exercises: [
            makeExercise('Tempo Push-Ups (or Deficit Push-Ups)', 'PUSH', 4, '12–18', 90, '3s down, tight glutes and abs — builds dense chest without bulk.'),
            makeExercise('Incline Dumbbell Press', 'PUSH', 4, '10–12', 90, 'Moderate DBs, full range of motion, clean upper-chest line.'),
            makeExercise('Low-to-High Cable Fly', 'PUSH', 3, '15', 90, 'Light weight, feel the chest fibers pinch across the sternum.'),
            makeExercise('Dumbbell Lateral Raises', 'PUSH', 4, '15–18', 90, 'Light DBs (3–6 kg), lead with elbows for wide athletic delts.'),
            makeExercise('Seated Dumbbell Shoulder Press', 'PUSH', 3, '10–12', 90, 'Ribs tucked down, never arch your lower back.'),
            makeExercise('Cable Woodchoppers', 'CORE', 3, '12 / side', 90, 'Rotate through torso with locked arms for carved obliques.'),
            makeExercise('Side Plank Reach-Through', 'CORE', 3, '12 / side', 90, 'Keep hips stacked high; slow controlled rotation.'),
          ],
        },
        {
          key: 'wed',
          dayNum: 3,
          short: 'WED',
          type: 'gym',
          title: 'Athletic Legs, Glutes & Core',
          shortFocus: 'Legs + Core',
          duration: '90–105 min',
          defaultMin: 95,
          weekKey: currentWeekKey,
          warmup: '12m: 5m stationary spin, hip 90/90s, bodyweight squats, glute bridges.',
          cooldown: '10m: Couch stretch, hamstring fold, ankle & calf stretching.',
          exercises: [
            makeExercise('Dumbbell Goblet Squat', 'LEGS', 4, '12–15', 120, 'Light-moderate DB at chest, upright torso, deep controlled reps.'),
            makeExercise('Walking Lunges', 'LEGS', 3, '12 / leg', 90, 'Bodyweight or light DBs; smooth balance and knee tracking.'),
            makeExercise('Dumbbell Romanian Deadlift', 'LEGS', 4, '12', 90, 'Hinge hips back keeping shins vertical; sharp hamstring & lower-back control.'),
            makeExercise('Seated / Lying Leg Curl', 'LEGS', 3, '12–15', 90, '3s lowering on every rep, no jerky momentum.'),
            makeExercise('Standing Calf Raises', 'LEGS', 4, '15–20', 90, 'Full 2s pause at bottom stretch and top squeeze.'),
            makeExercise('Ab Wheel Rollouts (Kneeling)', 'CORE', 4, '10–12', 90, 'Keep hips tucked under; stop before lower back sags.'),
            makeExercise('Slow Dead Bug', 'CORE', 3, '10 / side', 90, 'Exhale hard as opposite arm and leg extend.'),
          ],
        },
        {
          key: 'thu',
          dayNum: 4,
          short: 'THU',
          type: 'gym',
          title: 'Back Thickness, Rear Delts & Arms',
          shortFocus: 'Back Thick + Arms',
          duration: '95–110 min',
          defaultMin: 100,
          weekKey: currentWeekKey,
          warmup: '10m: Thoracic foam roll/extensions, dead hangs, light band rows.',
          cooldown: '10m: Seated twist, forearm & bicep stretch, dead hang decompression.',
          exercises: [
            makeExercise('Chest-Supported Dumbbell / Machine Row', 'BACK', 4, '12', 105, 'Zero lower-back fatigue; drive elbows back to sculpt mid-back.'),
            makeExercise('Inverted Bodyweight Rows', 'BACK', 4, '10–14', 90, 'Rigid plank body under bar/TRX; touch chest cleanly every rep.'),
            makeExercise('Reverse Pec Deck / Bent Rear Delt Fly', 'BACK', 3, '15', 90, 'Light weight, sweep arms wide for 3D rear shoulders.'),
            makeExercise('45° Back Extensions (Bodyweight)', 'BACK', 3, '15', 90, 'Controlled hinge for lower-back resilience and spinal definition.'),
            makeExercise('Incline Dumbbell Curls', 'ARMS', 3, '12–15', 90, 'Light DBs, elbows pinned back for long, lean bicep peak.'),
            makeExercise('Rope Tricep Pushdown + Overhead Ext', 'ARMS', 3, '12–15', 90, 'Split rope at bottom for horseshoe definition.'),
            makeExercise('Lying Leg Raises / Dragon Flag Negatives', 'CORE', 3, '10–12', 90, 'Lower legs slowly over 4 seconds without touching floor.'),
            makeExercise('Tuck L-Sit Hold (Parallettes / Dip Bars)', 'CORE', 3, '20–30s', 90, 'Push shoulders down hard; intense lower-ab & hip flexor tension.'),
          ],
        },
        {
          key: 'fri',
          dayNum: 5,
          short: 'FRI',
          type: 'gym',
          title: 'Calisthenics Control & Deep Core',
          shortFocus: 'Calisthenics + Core',
          duration: '95–110 min',
          defaultMin: 100,
          weekKey: currentWeekKey,
          warmup: '12m: 6m jump rope / shadowboxing, wrist prep, scapular push-ups.',
          cooldown: '10m: Shoulder opener, cobra stretch, wrist & forearm release.',
          exercises: [
            makeExercise('Chin-Ups (Underhand Grip)', 'BACK', 4, '6–10', 120, 'Clean dead-hang start, chin over bar; elite back + arm builder.'),
            makeExercise('Parallel Bar Dips (or Bench Dips)', 'PUSH', 4, '8–12', 105, 'Slight forward lean, controlled 90° depth.'),
            makeExercise('Pike Push-Ups', 'PUSH', 3, '8–12', 90, 'Builds lean athletic shoulders using pure bodyweight.'),
            makeExercise('Cable Face Pulls + External Rotation', 'BACK', 3, '15', 90, 'Light load, crisp scapular control.'),
            makeExercise('Hammer Curls + Forearm Wrist Curls', 'ARMS', 3, '15', 90, 'Wiry Bruce Lee forearm & brachioradialis definition.'),
            makeExercise('Hanging Windshield Wipers (Bent Knee)', 'CORE', 3, '10 / side', 90, 'Slow side-to-side arc; locks in deep obliques & grip.'),
            makeExercise('Plank Shoulder Taps', 'CORE', 3, '20 total', 90, 'Feet wider if needed; zero hip sway.'),
          ],
        },
        {
          key: 'sat',
          dayNum: 6,
          short: 'SAT',
          type: 'gym',
          title: 'Full-Body Athletic Conditioning & Core',
          shortFocus: 'Conditioning + Core',
          duration: '95–115 min',
          defaultMin: 100,
          weekKey: currentWeekKey,
          warmup: '12m: 8m light incline walk / rower + world’s greatest stretch.',
          cooldown: '15m: Full-body static stretching (hips, lats, hamstrings, spine).',
          exercises: [
            makeExercise('Kettlebell / Dumbbell Swings', 'CARDIO', 4, '15', 90, 'Light-moderate bell, crisp hip snap — fast-twitch power without bulk.'),
            makeExercise('Neutral-Grip Cable Row (Tempo 2-1-3)', 'BACK', 3, '15', 90, 'High-rep blood flow for upper-back detail.'),
            makeExercise('Bulgarian Split Squats', 'LEGS', 3, '10 / leg', 90, 'Bodyweight or light DBs; sharp unilateral leg definition.'),
            makeExercise('Push-Up to Renegade Row (Light DBs)', 'CORE', 3, '10 / side', 90, 'Anti-rotation core + chest + back in one athletic movement.'),
            makeExercise('Farmer’s Carry (Tall Posture)', 'BACK', 4, '40 meters', 90, 'Moderate DBs, shoulders packed back, traps & grip locked in.'),
            makeExercise('Bicycle Crunches (Slow Tempo)', 'CORE', 3, '20 total', 90, 'Pause 1s on every elbow-to-knee twist; no neck pulling.'),
            makeExercise('RKC Plank + Stomach Vacuum', 'CORE', 3, '30s + 20s', 90, 'Maximal tension plank followed by transverse abdominis vacuum.'),
          ],
        },
        {
          key: 'sun',
          dayNum: 0,
          short: 'SUN',
          type: 'cycling',
          title: 'Morning Cycling & Active Recovery',
          shortFocus: 'AM Cycling (Off Gym)',
          duration: '60–90 min',
          defaultMin: 65,
          weekKey: currentWeekKey,
          warmup: '10m: Easy high-cadence spin (85–95 rpm) to warm knees & hips.',
          cooldown: '15m: Calf, quad, hip-flexor & thoracic stretches + 1L hydration.',
          exercises: [
            makeExercise('Morning Steady Ride (Zone 2 Aerobic)', 'CARDIO', 1, '45–60 min', 90, 'Conversational nasal-breathing pace; keeps body fat low without bulking legs.'),
            makeExercise('Cadence Surge Intervals (Optional)', 'CARDIO', 4, '1 min fast / 2 min easy', 120, 'Smooth seated spin — sharpens cardiovascular conditioning.'),
            makeExercise('Post-Ride Core & Hip Decompression', 'CORE', 3, '45s hold', 90, 'Dead hang + gentle pelvic tilt / plank + full leg stretch.'),
          ],
        },
      ],
      history: [],
    };
  }

  function createEmptyState() {
    const today = new Date();
    const todayKey = formatDateKey(today);
    return {
      profile: {
        name: 'Alex',
        brand: 'NOCTURNE',
        waterGoal: 8,
        moveGoal: 30,
        readGoal: 20,
        bookTitle: 'Meditations',
      },
      days: {
        [todayKey]: createEmptyDay(),
      },
      schedule: [],
      inbox: [],
      habits: [],
      streaks: [],
      journal: [],
      year: {
        vision: '',
        goals: [],
        wheel: {
          axes: [...WHEEL_AXES],
          current: [5, 5, 5, 5, 5, 5, 5, 5],
          target: [8, 8, 8, 8, 8, 8, 8, 8],
        },
      },
      maps: createDefaultMaps('Alex'),
      training: createDefaultTraining(),
      notes: [
        {
          id: uid('note'),
          title: '2027 Doctrine',
          tag: 'manifesto',
          body: 'Write down the principles that govern your days.',
          updatedAt: Date.now(),
        },
      ],
      activeNoteId: null,
    };
  }

  function createEmptyDay() {
    return {
      top3: [
        { text: '', done: false },
        { text: '', done: false },
        { text: '', done: false },
      ],
      water: 0,
      sleep: 7.0,
      move: 0,
      readingPages: 0,
      mood: null,
      energy: null,
      heatmapOverride: null,
    };
  }

  function createDefaultMaps(ownerName = 'Alex') {
    const rootLabel = `${ownerName.toUpperCase()}'S 2027 FOCUS`;
    return {
      rootId: 'root',
      focusId: 'root',
      selectedId: 'root',
      nodes: {
        root: { id: 'root', parentId: null, label: rootLabel, x: 700, y: 420 },
        n_gym: { id: 'n_gym', parentId: 'root', label: 'GYM / CONDITIONING', x: 430, y: 240 },
        n_biz: { id: 'n_biz', parentId: 'root', label: 'CRAFT & WORK', x: 960, y: 230 },
        n_fin: { id: 'n_fin', parentId: 'root', label: 'CAPITAL & ASSETS', x: 990, y: 540 },
        n_rel: { id: 'n_rel', parentId: 'root', label: 'INNER CIRCLE', x: 690, y: 660 },
        n_trv: { id: 'n_trv', parentId: 'root', label: 'SOLITUDE & TRAVEL', x: 410, y: 540 },
        // Sub-branches under Gym
        n_gym_legs: { id: 'n_gym_legs', parentId: 'n_gym', label: 'Lower Body', x: 240, y: 150 },
        n_gym_push: { id: 'n_gym_push', parentId: 'n_gym', label: 'Chest & Shoulders', x: 210, y: 250 },
        n_gym_pull: { id: 'n_gym_pull', parentId: 'n_gym', label: 'Back & Grip', x: 250, y: 350 },
      },
    };
  }

  function createDemoState() {
    const today = new Date();
    const todayKey = formatDateKey(today);
    const yestKey = formatDateKey(addDays(today, -1));
    const twoAgoKey = formatDateKey(addDays(today, -2));

    const habitLogs1 = {};
    const habitLogs2 = {};
    const habitLogs3 = {};
    const habitLogs4 = {};
    for (let i = 1; i <= 6; i++) {
      const k = formatDateKey(addDays(today, -i));
      if (i % 2 === 1) habitLogs1[k] = true;
      if (i !== 3) habitLogs2[k] = true;
      if (i <= 4) habitLogs3[k] = true;
      if (i === 1 || i === 2 || i === 5) habitLogs4[k] = true;
    }

    const days = {};
    const sleepHistory = [7.5, 6.5, 8.0, 7.0, 6.0, 7.5, 7.0];
    for (let i = 6; i >= 1; i--) {
      const k = formatDateKey(addDays(today, -i));
      days[k] = {
        ...createEmptyDay(),
        sleep: sleepHistory[6 - i],
        readingPages: i * 4,
        move: i % 2 === 0 ? 35 : 20,
        water: 6,
        mood: 3,
        energy: 3,
      };
    }
    days[todayKey] = {
      top3: [
        { text: 'Ship architecture draft before dusk', done: true },
        { text: '45 minutes uninterrupted deep work', done: false },
        { text: 'Evening silence & tomorrow prep', done: false },
      ],
      water: 3,
      sleep: 7.5,
      move: 15,
      readingPages: 8,
      mood: 3,
      energy: 2,
      heatmapOverride: null,
    };

    return {
      profile: {
        name: 'Alex',
        brand: 'NOCTURNE',
        waterGoal: 8,
        moveGoal: 30,
        readGoal: 20,
        bookTitle: 'Meditations',
      },
      days,
      schedule: [
        {
          id: uid('blk'),
          title: 'Morning pages & black coffee',
          date: todayKey,
          hour: 7,
          minute: 30,
          repeatDays: [0, 1, 2, 3, 4, 5, 6],
          repeatLabel: 'DAILY',
          doneDates: { [todayKey]: true },
        },
        {
          id: uid('blk'),
          title: 'Deep work sprint',
          date: todayKey,
          hour: 11,
          minute: 0,
          repeatDays: [],
          repeatLabel: '',
          doneDates: {},
        },
        {
          id: uid('blk'),
          title: 'Dusk walk without phone',
          date: todayKey,
          hour: 17,
          minute: 0,
          repeatDays: [1, 3, 5],
          repeatLabel: 'MON WED FRI',
          doneDates: {},
        },
        {
          id: uid('blk'),
          title: 'Dinner with Elena',
          date: todayKey,
          hour: 20,
          minute: 0,
          repeatDays: [],
          repeatLabel: '',
          doneDates: {},
        },
        {
          id: uid('blk'),
          title: 'Heavy training session',
          date: formatDateKey(addDays(today, 1)),
          hour: 8,
          minute: 0,
          repeatDays: [],
          repeatLabel: '',
          doneDates: {},
        },
      ],
      inbox: [
        { id: uid('tsk'), text: 'Renew passport before spring', tag: 'ONCE', done: false },
        { id: uid('tsk'), text: 'Order matte black fountain ink', tag: 'TODAY', done: false },
        { id: uid('tsk'), text: 'Send quarterly invoice', tag: 'PRIORITY', done: true },
        { id: uid('tsk'), text: 'Archive old project notes', tag: 'ONCE', done: false },
      ],
      habits: [
        { id: uid('hab'), name: 'Move for 30 minutes', logs: habitLogs1 },
        { id: uid('hab'), name: 'Read before sleep', logs: habitLogs2 },
        { id: uid('hab'), name: 'Phone away by 10pm', logs: habitLogs3 },
        { id: uid('hab'), name: 'Plan tomorrow in 5 min', logs: habitLogs4 },
      ],
      streaks: [
        {
          id: uid('str'),
          title: 'No scrolling in bed',
          startDate: formatDateKey(addDays(today, -6)),
          goalDays: 21,
          bestDays: 11,
        },
        {
          id: uid('str'),
          title: 'No refined sugar on weekdays',
          startDate: formatDateKey(addDays(today, -13)),
          goalDays: 30,
          bestDays: 13,
        },
      ],
      journal: [
        { id: uid('jrn'), date: yestKey, text: 'Kept the morning quiet; finished two hard pages before noon.' },
        { id: uid('jrn'), date: twoAgoKey, text: 'Cold rain outside, clear mind inside. Less noise makes everything sharper.' },
      ],
      year: {
        vision: 'A year of deliberate restraint. Fewer commitments, deeper craft, stronger body, and unhurried evenings.',
        goals: [
          { id: uid('gol'), title: 'Ship flagship creative work in Q2', done: false },
          { id: uid('gol'), title: 'Maintain 4x weekly strength discipline', done: false },
          { id: uid('gol'), title: 'Build 12-month emergency runway', done: true },
          { id: uid('gol'), title: 'Read 24 enduring books', done: false },
        ],
        wheel: {
          axes: [...WHEEL_AXES],
          current: [7, 7, 8, 6, 7, 6, 4, 8],
          target: [9, 9, 9, 8, 9, 8, 8, 9],
        },
      },
      maps: createDefaultMaps('Alex'),
      training: createDefaultTraining(),
      notes: [
        {
          id: 'note_1',
          title: 'The Architecture of 2027',
          tag: '2027 · manifesto',
          body: 'Subtract before adding.\n\n1. Protect the first 90 minutes of every morning.\n2. Track only what changes behavior.\n3. Let weekends breathe.',
          updatedAt: Date.now() - 3600000,
        },
        {
          id: 'note_2',
          title: 'Reading Canon',
          tag: 'books',
          body: '- Meditations — Marcus Aurelius\n- Letters from a Stoic — Seneca\n- The Creative Act — Rick Rubin\n- Invisible Cities — Italo Calvino',
          updatedAt: Date.now() - 86400000,
        },
      ],
      activeNoteId: 'note_1',
    };
  }

  // ==================== STATE MANAGEMENT ====================
  let state = loadState();
  let activeTab = 'today';
  let weekOffset = 0; // 0 = current week
  let wheelEditMode = 'current'; // 'current' | 'target'
  let editingBlockId = null;
  let modalRepeatDays = new Set();

  // Maps pan/zoom state
  let mapPan = { x: -120, y: -60, zoom: 1 };

  // Rest timer state
  let restTimer = { targetSec: 90, remainingSec: 90, running: false, intervalId: null };

  // Live sync state
  let syncConfig = loadSyncConfig();
  let syncEventSource = null;
  let syncPushTimer = null;
  let hasReceivedInitialStream = false;

  function loadSyncConfig() {
    try {
      const raw = localStorage.getItem(SYNC_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            dbUrl: parsed.dbUrl || '',
            syncKey: parsed.syncKey || '',
            enabled: Boolean(parsed.enabled),
            deviceId: parsed.deviceId || uid('dev'),
            lastUpdatedAt: Number(parsed.lastUpdatedAt) || 0,
            pendingPush: Boolean(parsed.pendingPush),
          };
        }
      }
    } catch {
      // ignore invalid sync config
    }
    return {
      dbUrl: '',
      syncKey: '',
      enabled: false,
      deviceId: uid('dev'),
      lastUpdatedAt: 0,
      pendingPush: false,
    };
  }

  function saveSyncConfig() {
    try {
      localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(syncConfig));
    } catch (err) {
      console.warn('Failed to persist sync config:', err);
    }
  }

  function normalizeDbUrl(rawUrl) {
    return String(rawUrl || '').trim().replace(/\/+$/, '').replace(/\.json$/, '');
  }

  function getCloudEndpoint() {
    const base = normalizeDbUrl(syncConfig.dbUrl);
    const key = encodeURIComponent(String(syncConfig.syncKey || '').trim());
    if (!base || !key) return '';
    return `${base}/planners/${key}.json`;
  }

  function updateSyncBadge(label, mode = '') {
    const pill = document.getElementById('syncStatusBadge');
    const lbl = document.getElementById('syncStatusLabel');
    const cardLbl = document.getElementById('syncCardStateLabel');
    if (pill) {
      pill.classList.remove('live', 'syncing');
      if (mode) pill.classList.add(mode);
    }
    if (lbl) lbl.textContent = label;
    if (cardLbl) cardLbl.textContent = mode === 'live' ? 'Live · Real-Time' : label;
  }

  async function pushCloudState(showToast = false) {
    const endpoint = getCloudEndpoint();
    if (!syncConfig.enabled || !endpoint) return;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      syncConfig.pendingPush = true;
      saveSyncConfig();
      updateSyncBadge('Offline · Queued', 'syncing');
      return;
    }

    updateSyncBadge('Syncing...', 'syncing');
    const stamp = Date.now();
    syncConfig.lastUpdatedAt = stamp;
    try {
      const res = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updatedAt: stamp,
          updatedBy: syncConfig.deviceId,
          data: state,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      syncConfig.pendingPush = false;
      saveSyncConfig();
      updateSyncBadge('Live', 'live');
      if (showToast) toast('Pushed local state to cloud.');
    } catch (err) {
      syncConfig.pendingPush = true;
      saveSyncConfig();
      updateSyncBadge('Sync Error', 'syncing');
      if (showToast) toast(`Cloud push failed: ${err.message}`);
    }
  }

  async function pullCloudState(showToast = false) {
    const endpoint = getCloudEndpoint();
    if (!endpoint) {
      if (showToast) toast('Enter Database URL and Sync Passkey first.');
      return;
    }
    updateSyncBadge('Pulling...', 'syncing');
    try {
      const res = await fetch(endpoint);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      if (payload && payload.data) {
        state = ensureStateIntegrity(payload.data);
        syncConfig.lastUpdatedAt = Number(payload.updatedAt) || Date.now();
        syncConfig.pendingPush = false;
        saveSyncConfig();
        saveState({ skipCloud: true });
        renderAll();
        updateSyncBadge('Live', 'live');
        if (showToast) toast('Pulled latest state from cloud.');
      } else {
        updateSyncBadge('Live', 'live');
        if (showToast) toast('Cloud room is empty — push local data to initialize.');
      }
    } catch (err) {
      updateSyncBadge('Sync Error', 'syncing');
      if (showToast) toast(`Cloud pull failed: ${err.message}`);
    }
  }

  function scheduleCloudPush() {
    if (!syncConfig.enabled || !getCloudEndpoint()) return;
    if (syncPushTimer) clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(() => {
      pushCloudState(false);
    }, 350);
  }

  function stopCloudStream() {
    if (syncEventSource) {
      syncEventSource.close();
      syncEventSource = null;
    }
    hasReceivedInitialStream = false;
  }

  function startCloudStream() {
    stopCloudStream();
    const endpoint = getCloudEndpoint();
    if (!syncConfig.enabled || !endpoint) {
      updateSyncBadge('Local', '');
      return;
    }

    updateSyncBadge('Connecting...', 'syncing');
    const es = new EventSource(endpoint);
    syncEventSource = es;

    es.addEventListener('open', () => {
      updateSyncBadge('Live', 'live');
      if (syncConfig.pendingPush) pushCloudState(false);
    });

    es.addEventListener('put', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (!msg || msg.path !== '/') return;
        const payload = msg.data;

        if (!payload) {
          hasReceivedInitialStream = true;
          pushCloudState(false);
          return;
        }

        if (payload.data) {
          if (payload.updatedBy === syncConfig.deviceId) {
            hasReceivedInitialStream = true;
            return;
          }
          const incomingStamp = Number(payload.updatedAt) || 0;
          if (!hasReceivedInitialStream || incomingStamp >= (syncConfig.lastUpdatedAt || 0)) {
            hasReceivedInitialStream = true;
            state = ensureStateIntegrity(payload.data);
            syncConfig.lastUpdatedAt = incomingStamp || Date.now();
            syncConfig.pendingPush = false;
            saveSyncConfig();
            saveState({ skipCloud: true });
            renderAll();
            updateSyncBadge('Live', 'live');
          }
        }
      } catch (err) {
        console.warn('Stream parse error:', err);
      }
    });

    es.addEventListener('error', () => {
      updateSyncBadge(navigator.onLine === false ? 'Offline' : 'Reconnecting...', 'syncing');
    });
  }

  function toArray(val) {
    if (Array.isArray(val)) return val.filter((item) => item !== undefined && item !== null);
    if (val && typeof val === 'object') {
      return Object.keys(val)
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => val[k])
        .filter((item) => item !== undefined && item !== null);
    }
    return [];
  }

  function normalizeDayRecord(raw) {
    const base = createEmptyDay();
    const rec = raw && typeof raw === 'object' ? raw : {};
    const top3Arr = toArray(rec.top3);
    const normalizedTop3 = [0, 1, 2].map((i) => {
      const slot = top3Arr[i];
      return {
        text: slot && typeof slot.text === 'string' ? slot.text : '',
        done: Boolean(slot && slot.done),
      };
    });
    return {
      ...base,
      ...rec,
      top3: normalizedTop3,
      water: Number(rec.water) || 0,
      sleep: rec.sleep !== undefined && rec.sleep !== null ? Number(rec.sleep) : base.sleep,
      move: Number(rec.move) || 0,
      readingPages: Number(rec.readingPages) || 0,
      mood: rec.mood !== undefined ? rec.mood : null,
      energy: rec.energy !== undefined ? rec.energy : null,
      heatmapOverride: rec.heatmapOverride !== undefined ? rec.heatmapOverride : null,
    };
  }

  function ensureStateIntegrity(loaded) {
    const data = loaded && typeof loaded === 'object' ? loaded : {};

    data.profile = {
      name: 'Alex',
      brand: 'NOCTURNE',
      waterGoal: 8,
      moveGoal: 30,
      readGoal: 20,
      bookTitle: 'Meditations',
      ...(data.profile && typeof data.profile === 'object' ? data.profile : {}),
    };

    const rawDays = data.days && typeof data.days === 'object' ? data.days : {};
    const cleanDays = {};
    Object.keys(rawDays).forEach((k) => {
      cleanDays[k] = normalizeDayRecord(rawDays[k]);
    });
    data.days = cleanDays;

    data.schedule = toArray(data.schedule).map((b) => ({
      ...b,
      id: b.id || uid('blk'),
      title: b.title || 'Untitled',
      hour: Number(b.hour) || 9,
      minute: Number(b.minute) || 0,
      endHour: b.endHour !== undefined && b.endHour !== null ? Number(b.endHour) : null,
      endMinute: Number(b.endMinute) || 0,
      repeatDays: toArray(b.repeatDays).map(Number),
      repeatLabel: b.repeatLabel || '',
      doneDates: b.doneDates && typeof b.doneDates === 'object' ? b.doneDates : {},
    }));

    data.inbox = toArray(data.inbox).map((t) => ({
      ...t,
      id: t.id || uid('tsk'),
      text: t.text || '',
      tag: t.tag || 'ONCE',
      done: Boolean(t.done),
    }));

    data.habits = toArray(data.habits).map((h) => ({
      ...h,
      id: h.id || uid('hab'),
      name: h.name || '',
      logs: h.logs && typeof h.logs === 'object' ? h.logs : {},
    }));

    data.streaks = toArray(data.streaks);
    data.journal = toArray(data.journal);

    const rawYear = data.year && typeof data.year === 'object' ? data.year : {};
    const rawWheel = rawYear.wheel && typeof rawYear.wheel === 'object' ? rawYear.wheel : {};
    const axes = toArray(rawWheel.axes);
    const current = toArray(rawWheel.current).map((v) => Number(v) || 5);
    const target = toArray(rawWheel.target).map((v) => Number(v) || 8);
    data.year = {
      vision: typeof rawYear.vision === 'string' ? rawYear.vision : '',
      goals: toArray(rawYear.goals).map((g) => ({
        ...g,
        id: g.id || uid('gol'),
        title: g.title || '',
        done: Boolean(g.done),
      })),
      wheel: {
        axes: axes.length === WHEEL_AXES.length ? axes : [...WHEEL_AXES],
        current: current.length === WHEEL_AXES.length ? current : [5, 5, 5, 5, 5, 5, 5, 5],
        target: target.length === WHEEL_AXES.length ? target : [8, 8, 8, 8, 8, 8, 8, 8],
      },
    };

    if (!data.maps || typeof data.maps !== 'object' || !data.maps.nodes) {
      data.maps = createDefaultMaps(data.profile.name);
    }

    data.notes = toArray(data.notes).map((n) => ({
      ...n,
      id: n.id || uid('note'),
      title: n.title || '',
      tag: n.tag || '',
      body: n.body || '',
      updatedAt: Number(n.updatedAt) || Date.now(),
    }));

    const defaultTraining = createDefaultTraining();
    if (!data.training || typeof data.training !== 'object') {
      data.training = defaultTraining;
    } else {
      const planArr = toArray(data.training.plan);
      data.training.plan = (planArr.length > 0 ? planArr : defaultTraining.plan).map((day, idx) => {
        const fallbackDay = defaultTraining.plan[idx] || defaultTraining.plan[0];
        const exArr = toArray(day.exercises).map((ex) => {
          const setsCount = Math.max(1, Number(ex.sets) || 3);
          const rawCompleted = ex.completedSets;
          const completedArr = Array(setsCount).fill(false);
          if (Array.isArray(rawCompleted)) {
            for (let i = 0; i < setsCount; i++) completedArr[i] = Boolean(rawCompleted[i]);
          } else if (rawCompleted && typeof rawCompleted === 'object') {
            for (let i = 0; i < setsCount; i++) completedArr[i] = Boolean(rawCompleted[String(i)]);
          }
          return {
            ...ex,
            id: ex.id || uid('ex'),
            sets: setsCount,
            restSec: Number(ex.restSec) || 90,
            completedSets: completedArr,
            load: ex.load || '',
          };
        });
        return {
          ...fallbackDay,
          ...day,
          exercises: exArr,
        };
      });

      data.training.history = toArray(data.training.history);
      data.training.metrics = {
        weightKg: 58.0,
        pullupsMax: 6,
        plankSec: 60,
        rideKm: 18,
        ...(data.training.metrics && typeof data.training.metrics === 'object' ? data.training.metrics : {}),
      };
      if (!data.training.historyFilter) data.training.historyFilter = 'all';
      if (typeof data.training.selectedDayIndex !== 'number') {
        data.training.selectedDayIndex = (new Date().getDay() + 6) % 7;
      }
    }

    return data;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return ensureStateIntegrity(parsed);
      }
    } catch (err) {
      console.warn('Failed to parse saved planner state, loading demo.', err);
    }
    return createDemoState();
  }

  function saveState(options = {}) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      if (!options.skipCloud) {
        syncConfig.lastUpdatedAt = Date.now();
        saveSyncConfig();
        scheduleCloudPush();
      }
    } catch (err) {
      console.warn('Failed to persist state:', err);
    }
  }

  function getDayRecord(dateKey) {
    if (!state.days[dateKey]) {
      state.days[dateKey] = createEmptyDay();
    } else if (!Array.isArray(state.days[dateKey].top3) || state.days[dateKey].top3.length < 3) {
      state.days[dateKey] = normalizeDayRecord(state.days[dateKey]);
    }
    return state.days[dateKey];
  }

  function toast(msg) {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 2600);
  }

  // ==================== SCHEDULE MATCHING ====================
  function blockAppliesToDate(block, dateObj, dateKey) {
    if (block.repeatDays && block.repeatDays.length > 0) {
      return block.repeatDays.includes(dateObj.getDay());
    }
    return block.date === dateKey;
  }

  function isBlockDoneOnDate(block, dateKey) {
    return Boolean(block.doneDates && block.doneDates[dateKey]);
  }

  function toggleBlockDoneOnDate(blockId, dateKey) {
    const blk = state.schedule.find((b) => b.id === blockId);
    if (!blk) return;
    if (!blk.doneDates) blk.doneDates = {};
    blk.doneDates[dateKey] = !blk.doneDates[dateKey];
    saveState();
    renderAll();
  }

  // ==================== RENDER: HEADER & CLOCK ====================
  function renderTopbar() {
    document.getElementById('brandTitle').textContent = (state.profile.brand || 'NOCTURNE').toUpperCase();
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    document.getElementById('liveClock').textContent = `${hh}:${mm}`;
  }

  // ==================== RENDER: TODAY TAB ====================
  function renderToday() {
    const now = new Date();
    const todayKey = formatDateKey(now);
    const dayRec = getDayRecord(todayKey);

    // Hero date & greeting
    document.getElementById('heroDayLabel').textContent = DAY_NAMES_FULL[now.getDay()];
    document.getElementById('heroDateLabel').textContent = `${MONTH_SHORT[now.getMonth()]} ${now.getDate()}`;

    const hr = now.getHours();
    const greeting = hr < 12 ? 'Good morning.' : hr < 17 ? 'Good afternoon.' : 'Good evening.';
    document.getElementById('heroGreeting').textContent = greeting;

    // Year countdown or 2027 progress
    const target2027 = new Date(2027, 0, 1);
    const end2027 = new Date(2027, 11, 31);
    if (now < target2027) {
      const daysLeft = Math.max(0, diffDays(now, target2027));
      document.getElementById('countdownLabel').textContent = `${daysLeft} day${daysLeft === 1 ? '' : 's'} to 2027`;
      const start2026 = new Date(2026, 0, 1);
      const pct2026 = Math.min(100, Math.max(0, (diffDays(start2026, now) / 365) * 100));
      document.getElementById('yearCountdownBar').style.width = `${pct2026.toFixed(1)}%`;
    } else if (now <= end2027) {
      const dayOfYear = diffDays(target2027, now) + 1;
      const pct2027 = Math.min(100, Math.max(0, (dayOfYear / 365) * 100));
      document.getElementById('countdownLabel').textContent = `Day ${dayOfYear} of 365 · ${pct2027.toFixed(0)}%`;
      document.getElementById('yearCountdownBar').style.width = `${pct2027.toFixed(1)}%`;
    } else {
      document.getElementById('countdownLabel').textContent = `${now.getFullYear()}`;
      document.getElementById('yearCountdownBar').style.width = '100%';
    }
    document.getElementById('monthYearLabel').textContent = `${MONTH_FULL[now.getMonth()]} ${now.getFullYear()}`;

    // Today's blocks
    const todayBlocks = state.schedule
      .filter((b) => blockAppliesToDate(b, now, todayKey))
      .sort((a, b) => a.hour * 60 + (a.minute || 0) - (b.hour * 60 + (b.minute || 0)));

    const nextOpen = todayBlocks.find((b) => !isBlockDoneOnDate(b, todayKey));
    document.getElementById('heroNextUp').textContent = nextOpen
      ? `Next up: ${nextOpen.title} at ${formatBlockTimeRange(nextOpen)}`
      : todayBlocks.length > 0
      ? 'All scheduled blocks complete.'
      : 'Next up: Nothing scheduled yet.';

    // Completion ring (plan + top3 + habits)
    updateTodayCompletionRing(now, todayKey, dayRec, todayBlocks);

    // Render Top 3
    renderTop3(dayRec);

    // Render Today's Plan
    renderTodayPlan(todayBlocks, todayKey);

    // Render The List (inbox)
    renderInbox();

    // Render Water, Sleep, Move, Reading
    renderVitals(todayKey, dayRec);

    // Render Habits
    renderHabits(now, todayKey);

    // Render Streaks
    renderStreaks(now);

    // Render Check-in
    renderCheckin(todayKey, dayRec);

    // Render Journal
    renderJournal();
  }

  function updateTodayCompletionRing(now, todayKey, dayRec, todayBlocks) {
    const blocks = todayBlocks || state.schedule.filter((b) => blockAppliesToDate(b, now, todayKey));
    const filledTop3 = dayRec.top3.filter((t) => t.text.trim().length > 0);
    const doneTop3 = filledTop3.filter((t) => t.done).length;
    const doneBlocks = blocks.filter((b) => isBlockDoneOnDate(b, todayKey)).length;
    const doneHabits = state.habits.filter((h) => h.logs && h.logs[todayKey]).length;

    const totalItems = blocks.length + filledTop3.length + state.habits.length;
    const totalDone = doneBlocks + doneTop3 + doneHabits;
    const pct = totalItems > 0 ? Math.round((totalDone / totalItems) * 100) : 0;

    document.getElementById('todayPctLabel').textContent = `${pct}%`;
    document.getElementById('todayRingFill').style.strokeDashoffset =
      RING_CIRCUMFERENCE * (1 - pct / 100);
    document.getElementById('top3Meta').textContent = `${doneTop3} of 3`;
  }

  function renderTop3(dayRec) {
    const list = document.getElementById('top3List');
    list.innerHTML = '';
    const doneCount = dayRec.top3.filter((t) => t.done && t.text.trim()).length;
    document.getElementById('top3Meta').textContent = `${doneCount} of 3`;

    const placeholders = ['The one thing', 'Then this', 'And this'];
    dayRec.top3.forEach((slot, idx) => {
      const row = document.createElement('div');
      row.className = `top3-item${slot.done ? ' done' : ''}`;

      const num = document.createElement('span');
      num.className = 'top3-num';
      num.textContent = `0${idx + 1}`;

      const chk = document.createElement('button');
      chk.type = 'button';
      chk.className = `check-circle${slot.done ? ' checked' : ''}`;
      chk.ariaLabel = `Complete priority ${idx + 1}`;
      chk.addEventListener('click', () => {
        slot.done = !slot.done;
        saveState();
        renderToday();
      });

      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'top3-input';
      inp.value = slot.text;
      inp.placeholder = placeholders[idx];
      inp.addEventListener('input', (e) => {
        slot.text = e.target.value;
        saveState();
        const now = new Date();
        updateTodayCompletionRing(now, formatDateKey(now), dayRec);
      });

      row.append(num, chk, inp);
      list.appendChild(row);
    });
  }

  function renderTodayPlan(todayBlocks, todayKey) {
    const container = document.getElementById('todayPlanGroups');
    container.innerHTML = '';
    const doneCount = todayBlocks.filter((b) => isBlockDoneOnDate(b, todayKey)).length;
    document.getElementById('planMeta').textContent = `${doneCount} of ${todayBlocks.length}`;

    if (todayBlocks.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'hint-text';
      empty.textContent = 'No time blocks today. Add one below or sort from Clear Your Head.';
      container.appendChild(empty);
      return;
    }

    const groups = [
      { label: 'MORNING', items: todayBlocks.filter((b) => b.hour < 12) },
      { label: 'AFTERNOON', items: todayBlocks.filter((b) => b.hour >= 12 && b.hour < 17) },
      { label: 'EVENING', items: todayBlocks.filter((b) => b.hour >= 17) },
    ];

    groups.forEach((grp) => {
      if (grp.items.length === 0) return;
      const sec = document.createElement('div');
      const lbl = document.createElement('div');
      lbl.className = 'plan-group-label';
      lbl.textContent = grp.label;
      sec.appendChild(lbl);

      const list = document.createElement('div');
      list.className = 'plan-items';

      grp.items.forEach((blk) => {
        const isDone = isBlockDoneOnDate(blk, todayKey);
        const row = document.createElement('div');
        row.className = `plan-row${isDone ? ' done' : ''}`;

        const chk = document.createElement('button');
        chk.type = 'button';
        chk.className = `check-circle${isDone ? ' checked' : ''}`;
        chk.addEventListener('click', () => toggleBlockDoneOnDate(blk.id, todayKey));

        const time = document.createElement('span');
        time.className = 'plan-time';
        time.textContent = formatBlockTimeRange(blk);

        const title = document.createElement('span');
        title.className = 'plan-title';
        title.textContent = blk.title;
        title.title = 'Click to edit or set weekly repeat';
        title.addEventListener('click', () => openEditBlockModal(blk.id, todayKey));

        row.append(chk, time, title);

        if (blk.repeatLabel) {
          const badge = document.createElement('span');
          badge.className = 'tag-badge';
          badge.textContent = blk.repeatLabel;
          badge.addEventListener('click', () => openEditBlockModal(blk.id, todayKey));
          row.appendChild(badge);
        }

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'row-del';
        del.textContent = '×';
        del.title = 'Remove block';
        del.addEventListener('click', () => {
          state.schedule = state.schedule.filter((x) => x.id !== blk.id);
          saveState();
          renderAll();
        });
        row.appendChild(del);

        list.appendChild(row);
      });

      sec.appendChild(list);
      container.appendChild(sec);
    });
  }

  function renderInbox() {
    const list = document.getElementById('inboxList');
    list.innerHTML = '';
    const currentWeekKey = formatDateKey(getWeekStart(new Date()));
    let resetAny = false;
    state.inbox.forEach((task) => {
      if (task.tag === 'WEEKLY' && task.weekKey && task.weekKey !== currentWeekKey) {
        task.done = false;
        task.weekKey = currentWeekKey;
        resetAny = true;
      }
    });
    if (resetAny) saveState();

    const openCount = state.inbox.filter((t) => !t.done).length;
    document.getElementById('inboxMeta').textContent = `${openCount} open`;

    if (state.inbox.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'hint-text';
      empty.textContent = 'Unscheduled tasks rest here.';
      list.appendChild(empty);
      return;
    }

    const tags = ['TODAY', 'ONCE', 'WEEKLY', 'PRIORITY'];
    state.inbox.forEach((task) => {
      const li = document.createElement('li');
      li.className = `task-row${task.done ? ' done' : ''}`;

      const chk = document.createElement('button');
      chk.type = 'button';
      chk.className = `check-circle${task.done ? ' checked' : ''}`;
      chk.addEventListener('click', () => {
        task.done = !task.done;
        if (task.tag === 'WEEKLY') task.weekKey = currentWeekKey;
        saveState();
        renderInbox();
      });

      const txt = document.createElement('span');
      txt.className = 'task-text';
      txt.textContent = task.text;
      txt.addEventListener('click', () => {
        task.done = !task.done;
        if (task.tag === 'WEEKLY') task.weekKey = currentWeekKey;
        saveState();
        renderInbox();
      });

      const tagBtn = document.createElement('button');
      tagBtn.type = 'button';
      tagBtn.className = 'tag-badge';
      tagBtn.textContent = task.tag || 'ONCE';
      tagBtn.title = 'Click to cycle tag (TODAY / ONCE / WEEKLY / PRIORITY)';
      tagBtn.addEventListener('click', () => {
        const idx = tags.indexOf(task.tag || 'ONCE');
        task.tag = tags[(idx + 1) % tags.length];
        if (task.tag === 'WEEKLY') task.weekKey = currentWeekKey;
        saveState();
        renderInbox();
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'row-del';
      del.textContent = '×';
      del.addEventListener('click', () => {
        state.inbox = state.inbox.filter((x) => x.id !== task.id);
        saveState();
        renderInbox();
      });

      li.append(chk, txt, tagBtn, del);
      list.appendChild(li);
    });
  }

  function renderVitals(todayKey, dayRec) {
    // Water
    const waterGoal = Math.max(1, Number(state.profile.waterGoal) || 8);
    document.getElementById('waterCountLabel').textContent = `${dayRec.water}/${waterGoal}`;
    const waterPct = Math.min(100, (dayRec.water / waterGoal) * 100);
    document.getElementById('waterVesselFill').style.height = `${waterPct}%`;

    const dotsWrap = document.getElementById('waterDots');
    dotsWrap.innerHTML = '';
    const dotTotal = Math.min(12, waterGoal);
    for (let i = 1; i <= dotTotal; i++) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `water-dot${i <= dayRec.water ? ' filled' : ''}`;
      dot.ariaLabel = `${i} glasses`;
      dot.addEventListener('click', () => {
        dayRec.water = dayRec.water === i ? i - 1 : i;
        saveState();
        renderVitals(todayKey, dayRec);
      });
      dotsWrap.appendChild(dot);
    }

    // Sleep
    document.getElementById('sleepTodayVal').textContent = dayRec.sleep.toFixed(1);
    const barsWrap = document.getElementById('sleepBars');
    barsWrap.innerHTML = '';
    const today = new Date();
    let sleepSum = 0;
    let sleepDays = 0;
    for (let i = 6; i >= 0; i--) {
      const d = addDays(today, -i);
      const k = formatDateKey(d);
      const val = state.days[k] ? Number(state.days[k].sleep) || 0 : 0;
      if (val > 0) {
        sleepSum += val;
        sleepDays++;
      }
      const col = document.createElement('div');
      col.className = 'sleep-bar-col';

      const bar = document.createElement('div');
      bar.className = `sleep-bar${i === 0 ? ' today' : ''}`;
      bar.style.height = `${Math.min(100, Math.max(8, (val / 10) * 100))}%`;
      bar.title = `${DAY_NAMES_SHORT[d.getDay()]}: ${val.toFixed(1)}h`;

      const lbl = document.createElement('span');
      lbl.className = 'sleep-bar-day';
      lbl.textContent = DAY_NAMES_SHORT[d.getDay()][0];

      col.append(bar, lbl);
      barsWrap.appendChild(col);
    }
    const avg = sleepDays > 0 ? sleepSum / sleepDays : 0;
    document.getElementById('sleepAvgLabel').textContent = `avg ${avg.toFixed(1)}h`;

    // Move
    const moveGoal = Math.max(5, Number(state.profile.moveGoal) || 30);
    document.getElementById('moveGoalLabel').textContent = `goal ${moveGoal}m`;
    document.getElementById('moveMinVal').textContent = dayRec.move;
    const moveRatio = Math.min(1, dayRec.move / moveGoal);
    document.getElementById('moveRingFill').style.strokeDashoffset = RING_CIRCUMFERENCE * (1 - moveRatio);

    // Reading
    const readGoal = Math.max(1, Number(state.profile.readGoal) || 20);
    document.getElementById('readingBookInput').value = state.profile.bookTitle || '';
    document.getElementById('readingPageCount').textContent = `${dayRec.readingPages} / ${readGoal} pages`;
    const toGo = Math.max(0, readGoal - dayRec.readingPages);
    document.getElementById('readingToGo').textContent = toGo === 0 ? 'goal reached' : `${toGo} to go`;
    document.getElementById('readingProgressBar').style.width = `${Math.min(100, (dayRec.readingPages / readGoal) * 100)}%`;

    let weekPages = 0;
    for (let i = 0; i < 7; i++) {
      const k = formatDateKey(addDays(today, -i));
      weekPages += state.days[k] ? Number(state.days[k].readingPages) || 0 : 0;
    }
    document.getElementById('readingWeekLabel').textContent = `${weekPages} this wk`;
  }

  function renderHabits(today, todayKey) {
    const labelsRow = document.getElementById('habitsDayLabels');
    labelsRow.innerHTML = '<span>RITUAL</span>';
    const dayKeys = [];
    for (let i = 6; i >= 0; i--) {
      const d = addDays(today, -i);
      const k = formatDateKey(d);
      dayKeys.push(k);
      const sp = document.createElement('span');
      sp.textContent = DAY_NAMES_SHORT[d.getDay()][0];
      if (i === 0) sp.style.color = 'var(--text-bone)';
      labelsRow.appendChild(sp);
    }
    labelsRow.appendChild(document.createElement('span'));

    const list = document.getElementById('habitsList');
    list.innerHTML = '';
    const doneToday = state.habits.filter((h) => h.logs && h.logs[todayKey]).length;
    document.getElementById('habitsMeta').textContent = `${doneToday}/${state.habits.length} today`;

    state.habits.forEach((hab) => {
      const li = document.createElement('li');
      li.className = 'habit-row';

      const main = document.createElement('div');
      main.className = 'habit-main';
      const isToday = Boolean(hab.logs && hab.logs[todayKey]);

      const chk = document.createElement('button');
      chk.type = 'button';
      chk.className = `check-circle${isToday ? ' checked' : ''}`;
      chk.addEventListener('click', () => {
        if (!hab.logs) hab.logs = {};
        hab.logs[todayKey] = !hab.logs[todayKey];
        saveState();
        renderToday();
      });

      const name = document.createElement('span');
      name.className = 'habit-name';
      name.textContent = hab.name;
      main.append(chk, name);
      li.appendChild(main);

      dayKeys.forEach((dk, idx) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        const on = Boolean(hab.logs && hab.logs[dk]);
        dot.className = `habit-dot${on ? ' on' : ''}${idx === 6 ? ' today-col' : ''}`;
        dot.title = dk;
        dot.addEventListener('click', () => {
          if (!hab.logs) hab.logs = {};
          hab.logs[dk] = !hab.logs[dk];
          saveState();
          renderToday();
        });
        li.appendChild(dot);
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'row-del';
      del.textContent = '×';
      del.addEventListener('click', () => {
        state.habits = state.habits.filter((h) => h.id !== hab.id);
        saveState();
        renderToday();
      });
      li.appendChild(del);

      list.appendChild(li);
    });
  }

  function renderStreaks(today) {
    const list = document.getElementById('streaksList');
    list.innerHTML = '';

    if (state.streaks.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'hint-text';
      empty.textContent = 'No active streaks yet.';
      list.appendChild(empty);
      return;
    }

    state.streaks.forEach((st) => {
      const daysSince = Math.max(0, diffDays(parseDateKey(st.startDate), today));
      if (daysSince > (st.bestDays || 0)) st.bestDays = daysSince;
      const pct = Math.min(100, (daysSince / (st.goalDays || 30)) * 100);

      const li = document.createElement('li');
      li.className = 'streak-row';

      const cnt = document.createElement('div');
      cnt.className = 'streak-count';
      cnt.textContent = daysSince;

      const info = document.createElement('div');
      info.className = 'streak-info';

      const title = document.createElement('div');
      title.className = 'streak-title';
      title.textContent = st.title;

      const barTrack = document.createElement('div');
      barTrack.className = 'bar-track';
      const barFill = document.createElement('div');
      barFill.className = 'bar-fill';
      barFill.style.width = `${pct}%`;
      barTrack.appendChild(barFill);

      const sub = document.createElement('div');
      sub.className = 'streak-sub';
      sub.textContent = `goal ${st.goalDays || 30}d · best ${st.bestDays || daysSince}d`;

      info.append(title, barTrack, sub);

      const slipBtn = document.createElement('button');
      slipBtn.type = 'button';
      slipBtn.className = 'pill-btn';
      slipBtn.textContent = 'Slipped';
      slipBtn.addEventListener('click', () => {
        st.startDate = formatDateKey(new Date());
        saveState();
        renderStreaks(new Date());
        toast(`Reset streak: ${st.title}`);
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'row-del';
      del.textContent = '×';
      del.addEventListener('click', () => {
        state.streaks = state.streaks.filter((x) => x.id !== st.id);
        saveState();
        renderStreaks(new Date());
      });

      li.append(cnt, info, slipBtn, del);
      list.appendChild(li);
    });
  }

  function renderCheckin(todayKey, dayRec) {
    const moodWrap = document.getElementById('moodTiles');
    const energyWrap = document.getElementById('energyTiles');
    moodWrap.innerHTML = '';
    energyWrap.innerHTML = '';

    const status = [];
    if (dayRec.mood !== null) status.push(MOOD_LABELS[dayRec.mood]);
    if (dayRec.energy !== null) status.push(ENERGY_LABELS[dayRec.energy]);
    document.getElementById('checkinStatus').textContent = status.length ? status.join(' · ') : 'unlogged';

    function makeTiles(wrap, labels, currentVal, onSelect) {
      labels.forEach((lbl, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `checkin-tile${currentVal === idx ? ' selected' : ''}`;

        const bars = document.createElement('div');
        bars.className = 'signal-bars';
        for (let b = 0; b < 5; b++) {
          const bar = document.createElement('i');
          bar.style.height = `${4 + b * 2}px`;
          if (b <= idx) bar.className = 'lit';
          bars.appendChild(bar);
        }

        const span = document.createElement('span');
        span.textContent = lbl;

        btn.append(bars, span);
        btn.addEventListener('click', () => onSelect(idx));
        wrap.appendChild(btn);
      });
    }

    makeTiles(moodWrap, MOOD_LABELS, dayRec.mood, (idx) => {
      dayRec.mood = dayRec.mood === idx ? null : idx;
      saveState();
      renderCheckin(todayKey, dayRec);
    });

    makeTiles(energyWrap, ENERGY_LABELS, dayRec.energy, (idx) => {
      dayRec.energy = dayRec.energy === idx ? null : idx;
      saveState();
      renderCheckin(todayKey, dayRec);
    });
  }

  function renderJournal() {
    const list = document.getElementById('journalEntries');
    list.innerHTML = '';
    document.getElementById('journalCountLabel').textContent = `${state.journal.length} entries`;

    const sorted = [...state.journal].sort((a, b) => (a.date < b.date ? 1 : -1));
    sorted.slice(0, 12).forEach((entry) => {
      const li = document.createElement('li');
      li.className = 'journal-row';

      const d = parseDateKey(entry.date);
      const dateEl = document.createElement('span');
      dateEl.className = 'journal-date';
      dateEl.textContent = `${MONTH_SHORT[d.getMonth()]} ${String(d.getDate()).padStart(2, '0')}`;

      const txt = document.createElement('span');
      txt.className = 'journal-text';
      txt.textContent = entry.text;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'row-del';
      del.textContent = '×';
      del.addEventListener('click', () => {
        state.journal = state.journal.filter((j) => j.id !== entry.id);
        saveState();
        renderJournal();
      });

      li.append(dateEl, txt, del);
      list.appendChild(li);
    });
  }

  // ==================== RENDER: WEEK TAB ====================
  function renderWeek() {
    const now = new Date();
    const todayKey = formatDateKey(now);
    const start = addDays(getWeekStart(now), weekOffset * 7);
    const end = addDays(start, 6);

    document.getElementById('weekRangeLabel').textContent =
      `${MONTH_SHORT[start.getMonth()]} ${start.getDate()} — ${MONTH_SHORT[end.getMonth()]} ${end.getDate()}`;

    const grid = document.getElementById('weekGrid');
    grid.innerHTML = '';

    // Corner
    const corner = document.createElement('div');
    corner.className = 'wg-corner';
    grid.appendChild(corner);

    const weekDays = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const k = formatDateKey(d);
      weekDays.push({ date: d, key: k });

      const head = document.createElement('div');
      head.className = `wg-day-head${k === todayKey ? ' today' : ''}`;
      const dn = document.createElement('div');
      dn.className = 'wg-day-name';
      dn.textContent = DAY_NAMES_SHORT[d.getDay()];
      const num = document.createElement('div');
      num.className = 'wg-day-num';
      num.textContent = d.getDate();
      head.append(dn, num);
      grid.appendChild(head);
    }

    // Hours 5..22 in 30-min increments (5:00, 5:30, 6:00, 6:30, ...)
    for (let hr = DAY_START_HOUR; hr <= DAY_END_HOUR; hr++) {
      for (const min of [0, 30]) {
        const isHalf = min === 30;
        const tCell = document.createElement('div');
        tCell.className = `wg-time-cell${isHalf ? ' half-hour' : ''}`;
        tCell.textContent = formatHourLabel(hr, min);
        grid.appendChild(tCell);

        weekDays.forEach(({ date, key }) => {
          const slot = document.createElement('div');
          slot.className = `wg-slot${isHalf ? ' half-hour' : ''}`;
          slot.dataset.date = key;
          slot.dataset.hour = String(hr);
          slot.dataset.minute = String(min);

          // Drag & drop target
          slot.addEventListener('dragover', (e) => {
            e.preventDefault();
            slot.classList.add('drag-over');
          });
          slot.addEventListener('dragleave', () => slot.classList.remove('drag-over'));
          slot.addEventListener('drop', (e) => {
            e.preventDefault();
            slot.classList.remove('drag-over');
            const blkId = e.dataTransfer.getData('text/plain');
            moveBlockToSlot(blkId, key, hr, min);
          });

          // Click empty slot to add
          slot.addEventListener('click', (e) => {
            if (e.target !== slot) return;
            openNewBlockModal(key, hr, min);
          });

          const matching = state.schedule.filter((b) => {
            const bMinSlot = (b.minute || 0) >= 30 ? 30 : 0;
            return blockAppliesToDate(b, date, key) && b.hour === hr && bMinSlot === min;
          });
          matching.forEach((blk, idx) => {
            const isDone = isBlockDoneOnDate(blk, key);
            const durMin = getBlockDurationMinutes(blk);
            const maxSpan = Math.max(1, Math.floor(((DAY_END_HOUR + 1) * 60 - (hr * 60 + min)) / 30));
            const spanSlots = Math.min(maxSpan, Math.max(1, Math.round(durMin / 30)));
            const isMulti = spanSlots >= 2;

            const card = document.createElement('div');
            card.className = `week-block${isMulti ? ' multi-slot' : ''}${isDone ? ' done' : ''}`;
            card.style.height = `${spanSlots * 34 - 4}px`;
            if (matching.length > 1) {
              card.style.width = `calc(${100 / matching.length}% - 4px)`;
              card.style.left = `calc(${(idx * 100) / matching.length}% + 2px)`;
            }
            card.draggable = true;
            card.addEventListener('dragstart', (e) => {
              e.dataTransfer.setData('text/plain', blk.id);
            });
            card.addEventListener('click', (e) => {
              e.stopPropagation();
              openEditBlockModal(blk.id, key);
            });

            const headRow = document.createElement('div');
            headRow.className = 'week-block-head';

            const ttl = document.createElement('span');
            ttl.className = 'week-block-title';
            ttl.textContent = blk.title;
            headRow.appendChild(ttl);

            if (blk.repeatLabel) {
              const dot = document.createElement('span');
              dot.className = 'card-meta';
              dot.textContent = '↻';
              headRow.appendChild(dot);
            }
            card.appendChild(headRow);

            const hasEnd = blk.endHour !== null && blk.endHour !== undefined;
            if (isMulti) {
              const timeMeta = document.createElement('span');
              timeMeta.className = 'week-block-time';
              timeMeta.textContent = formatBlockTimeRange(blk);
              card.appendChild(timeMeta);
            } else if (hasEnd || (blk.minute || 0) !== min) {
              ttl.textContent = `${formatBlockTimeRange(blk)} · ${blk.title}`;
            }

            slot.appendChild(card);
          });

          grid.appendChild(slot);
        });
      }
    }

    // Week in Numbers
    let totalBlocks = 0;
    let doneBlocks = 0;
    let moveTotal = 0;
    let sleepSum = 0;
    let sleepN = 0;
    let habitsHit = 0;

    weekDays.forEach(({ date, key }) => {
      const blocks = state.schedule.filter((b) => blockAppliesToDate(b, date, key));
      totalBlocks += blocks.length;
      doneBlocks += blocks.filter((b) => isBlockDoneOnDate(b, key)).length;
      const rec = state.days[key];
      if (rec) {
        moveTotal += Number(rec.move) || 0;
        if (rec.sleep > 0) {
          sleepSum += Number(rec.sleep);
          sleepN++;
        }
      }
      state.habits.forEach((h) => {
        if (h.logs && h.logs[key]) habitsHit++;
      });
    });

    const stats = [
      { val: `${doneBlocks}/${totalBlocks}`, lbl: 'Blocks completed' },
      { val: `${totalBlocks > 0 ? Math.round((doneBlocks / totalBlocks) * 100) : 0}%`, lbl: 'Execution rate' },
      { val: `${sleepN > 0 ? (sleepSum / sleepN).toFixed(1) : '0.0'}h`, lbl: 'Average sleep' },
      { val: `${moveTotal}m`, lbl: 'Movement logged' },
      { val: `${habitsHit}`, lbl: 'Rituals kept' },
    ];

    const statsGrid = document.getElementById('weekStatsGrid');
    statsGrid.innerHTML = '';
    stats.forEach((s) => {
      const box = document.createElement('div');
      box.className = 'week-stat-box';
      const v = document.createElement('div');
      v.className = 'week-stat-val';
      v.textContent = s.val;
      const l = document.createElement('div');
      l.className = 'week-stat-lbl';
      l.textContent = s.lbl;
      box.append(v, l);
      statsGrid.appendChild(box);
    });
  }

  function moveBlockToSlot(blkId, targetDateKey, targetHour, targetMinute = 0) {
    const blk = state.schedule.find((b) => b.id === blkId);
    if (!blk) return;
    const hasEnd = blk.endHour !== null && blk.endHour !== undefined;
    const durMin = hasEnd ? getBlockDurationMinutes(blk) : 0;
    if (blk.repeatDays && blk.repeatDays.length > 0) {
      // Detach recurring block to specific date/hour
      blk.repeatDays = [];
      blk.repeatLabel = '';
    }
    blk.date = targetDateKey;
    blk.hour = targetHour;
    blk.minute = targetMinute;
    if (hasEnd) {
      const newEnd = Math.min((DAY_END_HOUR + 1) * 60, targetHour * 60 + targetMinute + durMin);
      blk.endHour = Math.floor(newEnd / 60);
      blk.endMinute = newEnd % 60;
    }
    saveState();
    renderAll();
    toast(`Moved "${blk.title}" to ${targetDateKey} ${formatBlockTimeRange(blk)}`);
  }

  // ==================== BLOCK MODAL ====================
  function syncModalRepeatUI() {
    document.querySelectorAll('#modalRepeatDays [data-day]').forEach((btn) => {
      const d = Number(btn.dataset.day);
      btn.classList.toggle('active', modalRepeatDays.has(d));
    });

    const size = modalRepeatDays.size;
    const isWeekdays = size === 5 && [1, 2, 3, 4, 5].every((d) => modalRepeatDays.has(d));
    let activePreset = 'custom';
    if (size === 0) activePreset = 'none';
    else if (size === 7) activePreset = 'daily';
    else if (isWeekdays) activePreset = 'weekdays';
    else if (size === 1) activePreset = 'weekly';

    document.querySelectorAll('#modalRepeatPresets [data-repeat-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.repeatPreset === activePreset);
    });
  }

  function snapModalMinute(minVal) {
    return [0, 15, 30, 45].includes(minVal) ? minVal : Math.floor((minVal || 0) / 30) * 30;
  }

  function setModalTimeSelects(hour, minute, endHour, endMinute) {
    document.getElementById('modalBlockHour').value = String(hour);
    document.getElementById('modalBlockMinute').value = String(snapModalMinute(minute));
    const endHourEl = document.getElementById('modalBlockEndHour');
    const endMinEl = document.getElementById('modalBlockEndMinute');
    if (endHour === null || endHour === undefined || endHour === '') {
      endHourEl.value = '';
      endMinEl.value = '0';
      endMinEl.disabled = true;
    } else {
      endHourEl.value = String(Math.min(DAY_END_HOUR + 1, endHour));
      endMinEl.value = String(snapModalMinute(endMinute || 0));
      endMinEl.disabled = false;
    }
  }

  function openNewBlockModal(dateKey, hour, minute = 0) {
    editingBlockId = null;
    document.getElementById('blockModalTitle').textContent = 'NEW TIME BLOCK';
    document.getElementById('modalBlockTitle').value = '';
    document.getElementById('modalBlockDate').value = dateKey;
    const endTotal = Math.min((DAY_END_HOUR + 1) * 60, hour * 60 + minute + 30);
    setModalTimeSelects(hour, minute, Math.floor(endTotal / 60), endTotal % 60);
    modalRepeatDays = new Set();
    syncModalRepeatUI();
    document.getElementById('modalDeleteBlockBtn').style.display = 'none';
    document.getElementById('modalToggleDoneBtn').style.display = 'none';
    document.getElementById('blockModal').hidden = false;
    document.getElementById('modalBlockTitle').focus();
  }

  function openEditBlockModal(blockId, contextDateKey) {
    const blk = state.schedule.find((b) => b.id === blockId);
    if (!blk) return;
    editingBlockId = blockId;
    document.getElementById('blockModalTitle').textContent = 'EDIT BLOCK';
    document.getElementById('modalBlockTitle').value = blk.title;
    document.getElementById('modalBlockDate').value = contextDateKey || blk.date;
    setModalTimeSelects(blk.hour, blk.minute || 0, blk.endHour, blk.endMinute);
    modalRepeatDays = new Set(Array.isArray(blk.repeatDays) ? blk.repeatDays : []);
    syncModalRepeatUI();
    document.getElementById('modalDeleteBlockBtn').style.display = 'inline-block';
    document.getElementById('modalToggleDoneBtn').style.display = 'inline-block';
    document.getElementById('modalToggleDoneBtn').dataset.dateKey = contextDateKey || blk.date;
    document.getElementById('blockModal').hidden = false;
  }

  function closeBlockModal() {
    document.getElementById('blockModal').hidden = true;
    editingBlockId = null;
  }

  // ==================== RENDER: 2027 TAB ====================
  function renderYear() {
    document.getElementById('yearVisionInput').value = state.year.vision || '';

    // Annual goals
    const goalsList = document.getElementById('annualGoalsList');
    goalsList.innerHTML = '';
    const doneGoals = state.year.goals.filter((g) => g.done).length;
    document.getElementById('goalsMeta').textContent = `${doneGoals} / ${state.year.goals.length}`;

    state.year.goals.forEach((goal) => {
      const li = document.createElement('li');
      li.className = `goal-row${goal.done ? ' done' : ''}`;

      const chk = document.createElement('button');
      chk.type = 'button';
      chk.className = `check-circle${goal.done ? ' checked' : ''}`;
      chk.addEventListener('click', () => {
        goal.done = !goal.done;
        saveState();
        renderYear();
      });

      const title = document.createElement('span');
      title.className = 'goal-title';
      title.textContent = goal.title;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'row-del';
      del.textContent = '×';
      del.addEventListener('click', () => {
        state.year.goals = state.year.goals.filter((g) => g.id !== goal.id);
        saveState();
        renderYear();
      });

      li.append(chk, title, del);
      goalsList.appendChild(li);
    });

    renderLifeWheel();
    renderHeatmap();
  }

  function renderLifeWheel() {
    const wheel = state.year.wheel;
    const slidersWrap = document.getElementById('wheelSlidersList');
    slidersWrap.innerHTML = '';

    const activeArr = wheelEditMode === 'current' ? wheel.current : wheel.target;

    wheel.axes.forEach((axis, idx) => {
      const row = document.createElement('div');
      row.className = 'wheel-slider-row';

      const lbl = document.createElement('label');
      lbl.textContent = axis;

      const range = document.createElement('input');
      range.type = 'range';
      range.min = '1';
      range.max = '10';
      range.value = String(activeArr[idx]);
      range.className = 'gothic-range';

      const val = document.createElement('span');
      val.textContent = String(activeArr[idx]);

      range.addEventListener('input', (e) => {
        activeArr[idx] = Number(e.target.value);
        val.textContent = e.target.value;
        saveState();
        drawLifeWheelSvg();
        updateWheelFocusCue();
      });

      row.append(lbl, range, val);
      slidersWrap.appendChild(row);
    });

    updateWheelFocusCue();
    drawLifeWheelSvg();
  }

  function updateWheelFocusCue() {
    const { axes, current } = state.year.wheel;
    let minVal = Infinity;
    let minAxis = axes[0];
    current.forEach((v, i) => {
      if (v < minVal) {
        minVal = v;
        minAxis = axes[i];
      }
    });
    document.getElementById('wheelFocusCue').textContent = `Lowest right now: ${minAxis} (${minVal}/10). Start there.`;
  }

  function drawLifeWheelSvg() {
    const svg = document.getElementById('lifeWheelSvg');
    svg.innerHTML = '';
    const ns = 'http://www.w3.org/2000/svg';
    const cx = 180;
    const cy = 180;
    const maxR = 124;
    const n = state.year.wheel.axes.length;

    // Concentric octagons
    for (let ring = 2; ring <= 10; ring += 2) {
      const r = (ring / 10) * maxR;
      const pts = [];
      for (let i = 0; i < n; i++) {
        const ang = (Math.PI * 2 * i) / n - Math.PI / 2;
        pts.push(`${(cx + r * Math.cos(ang)).toFixed(1)},${(cy + r * Math.sin(ang)).toFixed(1)}`);
      }
      const poly = document.createElementNS(ns, 'polygon');
      poly.setAttribute('points', pts.join(' '));
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', ring === 10 ? '#2f2f38' : '#1b1b21');
      poly.setAttribute('stroke-width', '1');
      svg.appendChild(poly);
    }

    // Spokes + axis labels
    state.year.wheel.axes.forEach((axis, i) => {
      const ang = (Math.PI * 2 * i) / n - Math.PI / 2;
      const x2 = cx + maxR * Math.cos(ang);
      const y2 = cy + maxR * Math.sin(ang);

      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', cx);
      line.setAttribute('y1', cy);
      line.setAttribute('x2', x2.toFixed(1));
      line.setAttribute('y2', y2.toFixed(1));
      line.setAttribute('stroke', '#1b1b21');
      line.setAttribute('stroke-width', '1');
      svg.appendChild(line);

      const lx = cx + (maxR + 24) * Math.cos(ang);
      const ly = cy + (maxR + 24) * Math.sin(ang);
      const txt = document.createElementNS(ns, 'text');
      txt.setAttribute('x', lx.toFixed(1));
      txt.setAttribute('y', (ly + 4).toFixed(1));
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('fill', '#9b978f');
      txt.setAttribute('font-size', '11');
      txt.setAttribute('font-family', 'JetBrains Mono, monospace');
      txt.textContent = axis;
      svg.appendChild(txt);
    });

    function buildPolygon(values, fill, stroke, dash = '') {
      const pts = values.map((v, i) => {
        const r = (v / 10) * maxR;
        const ang = (Math.PI * 2 * i) / n - Math.PI / 2;
        return `${(cx + r * Math.cos(ang)).toFixed(1)},${(cy + r * Math.sin(ang)).toFixed(1)}`;
      });
      const poly = document.createElementNS(ns, 'polygon');
      poly.setAttribute('points', pts.join(' '));
      poly.setAttribute('fill', fill);
      poly.setAttribute('stroke', stroke);
      poly.setAttribute('stroke-width', '1.6');
      if (dash) poly.setAttribute('stroke-dasharray', dash);
      svg.appendChild(poly);
    }

    // Target polygon (dashed silver)
    buildPolygon(state.year.wheel.target, 'rgba(155, 151, 143, 0.08)', '#7d7a74', '4 3');
    // Current polygon (solid bone)
    buildPolygon(state.year.wheel.current, 'rgba(234, 230, 222, 0.16)', '#eae6de');

    // Interactive clickable score points for active mode
    const activeValues = wheelEditMode === 'current' ? state.year.wheel.current : state.year.wheel.target;
    activeValues.forEach((v, i) => {
      const r = (v / 10) * maxR;
      const ang = (Math.PI * 2 * i) / n - Math.PI / 2;
      const px = cx + r * Math.cos(ang);
      const py = cy + r * Math.sin(ang);

      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', px.toFixed(1));
      dot.setAttribute('cy', py.toFixed(1));
      dot.setAttribute('r', '4.5');
      dot.setAttribute('fill', '#eae6de');
      dot.setAttribute('stroke', '#040405');
      dot.setAttribute('stroke-width', '1.5');
      dot.style.cursor = 'pointer';
      dot.addEventListener('click', () => {
        activeValues[i] = activeValues[i] >= 10 ? 1 : activeValues[i] + 1;
        saveState();
        renderLifeWheel();
      });
      svg.appendChild(dot);
    });
  }

  function computeDayActivityLevel(dateKey) {
    const rec = state.days[dateKey];
    if (rec && rec.heatmapOverride !== null && rec.heatmapOverride !== undefined) {
      return rec.heatmapOverride;
    }
    let score = 0;
    if (rec) {
      if (rec.water >= 4) score++;
      if (rec.move >= 15) score++;
      if (rec.readingPages >= 5) score++;
      if (rec.mood !== null || rec.energy !== null) score++;
      score += rec.top3.filter((t) => t.done).length;
    }
    state.habits.forEach((h) => {
      if (h.logs && h.logs[dateKey]) score++;
    });
    if (score === 0) return 0;
    if (score <= 2) return 1;
    if (score <= 4) return 2;
    if (score <= 6) return 3;
    return 4;
  }

  function renderHeatmap() {
    const grid = document.getElementById('heatmapGrid');
    const monthsRow = document.getElementById('heatmapMonths');
    grid.innerHTML = '';
    monthsRow.innerHTML = '';

    // 2027 full year grid (Jan 1 2027 -> Dec 31 2027)
    const jan1 = new Date(2027, 0, 1);
    const dec31 = new Date(2027, 11, 31);
    const startPad = (jan1.getDay() + 6) % 7; // Monday-first padding (0..6)

    const totalCells = startPad + 365;
    const totalCols = Math.ceil(totalCells / 7);
    monthsRow.style.gridTemplateColumns = `repeat(${totalCols}, 13px)`;

    const monthColMap = {};
    for (let i = 0; i < 365; i++) {
      const d = addDays(jan1, i);
      if (d.getDate() === 1) {
        const colIdx = Math.floor((startPad + i) / 7);
        monthColMap[colIdx] = MONTH_SHORT[d.getMonth()];
      }
    }

    for (let c = 0; c < totalCols; c++) {
      const lbl = document.createElement('span');
      lbl.textContent = monthColMap[c] || '';
      monthsRow.appendChild(lbl);
    }

    for (let p = 0; p < startPad; p++) {
      const blank = document.createElement('span');
      blank.className = 'hm-cell empty';
      grid.appendChild(blank);
    }

    let activeDays = 0;
    for (let i = 0; i < 365; i++) {
      const d = addDays(jan1, i);
      const k = formatDateKey(d);
      const lvl = computeDayActivityLevel(k);
      if (lvl > 0) activeDays++;

      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = `hm-cell lvl-${lvl}`;
      cell.title = `${k} · Intensity ${lvl}/4 (click to cycle)`;
      cell.addEventListener('click', () => {
        const rec = getDayRecord(k);
        const curr = computeDayActivityLevel(k);
        rec.heatmapOverride = (curr + 1) % 5;
        saveState();
        renderHeatmap();
      });
      grid.appendChild(cell);
    }

    document.getElementById('heatmapLoggedCount').textContent = `${activeDays} active days`;
  }

  // ==================== RENDER: MAPS TAB ====================
  function renderMaps() {
    const maps = state.maps;
    const focusNode = maps.nodes[maps.focusId] || maps.nodes[maps.rootId];
    if (!focusNode) return;

    // Breadcrumbs from focusId up to rootId
    const crumbs = [];
    let cur = focusNode;
    while (cur) {
      crumbs.unshift(cur);
      cur = cur.parentId ? maps.nodes[cur.parentId] : null;
    }

    const bcWrap = document.getElementById('mapsBreadcrumbs');
    bcWrap.innerHTML = '';
    crumbs.forEach((node, idx) => {
      if (idx > 0) {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '›';
        bcWrap.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `crumb-btn${node.id === maps.focusId ? ' current' : ''}`;
      btn.textContent = node.label;
      btn.addEventListener('click', () => {
        maps.focusId = node.id;
        maps.selectedId = node.id;
        saveState();
        renderMaps();
        fitMapToView();
      });
      bcWrap.appendChild(btn);
    });

    // Collect visible subtree (focusNode + descendants, or direct children + grandchildren)
    const visibleIds = new Set();
    function collectSubtree(id) {
      visibleIds.add(id);
      Object.values(maps.nodes).forEach((n) => {
        if (n.parentId === id) collectSubtree(n.id);
      });
    }
    collectSubtree(focusNode.id);

    const visibleNodes = Array.from(visibleIds).map((id) => maps.nodes[id]).filter(Boolean);

    // Draw SVG edges
    const edgesSvg = document.getElementById('mapsEdges');
    edgesSvg.innerHTML = '';
    const ns = 'http://www.w3.org/2000/svg';

    visibleNodes.forEach((node) => {
      if (!node.parentId || !visibleIds.has(node.parentId)) return;
      const parent = maps.nodes[node.parentId];
      if (!parent) return;

      const path = document.createElementNS(ns, 'path');
      const mx = (parent.x + node.x) / 2;
      const d = `M ${parent.x} ${parent.y} C ${mx} ${parent.y}, ${mx} ${node.y}, ${node.x} ${node.y}`;
      path.setAttribute('d', d);
      path.setAttribute('class', 'map-edge');
      edgesSvg.appendChild(path);
    });

    // Draw nodes
    const nodesWrap = document.getElementById('mapsNodes');
    nodesWrap.innerHTML = '';

    visibleNodes.forEach((node) => {
      const childCount = Object.values(maps.nodes).filter((n) => n.parentId === node.id).length;
      const el = document.createElement('div');
      el.className = `map-node${node.id === focusNode.id ? ' root' : ''}${node.id === maps.selectedId ? ' selected' : ''}`;
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;

      const lbl = document.createElement('div');
      lbl.className = 'map-node-label';
      lbl.textContent = node.label;
      el.appendChild(lbl);

      if (childCount > 0) {
        const sub = document.createElement('div');
        sub.className = 'map-node-sub';
        sub.textContent = `${childCount} branch${childCount === 1 ? '' : 'es'}`;
        el.appendChild(sub);
      }

      // Drag node
      el.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        maps.selectedId = node.id;
        document.querySelectorAll('.map-node').forEach((n) => n.classList.remove('selected'));
        el.classList.add('selected');

        const startX = e.clientX;
        const startY = e.clientY;
        const origX = node.x;
        const origY = node.y;
        let moved = false;

        function onMove(ev) {
          const dx = (ev.clientX - startX) / mapPan.zoom;
          const dy = (ev.clientY - startY) / mapPan.zoom;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
          node.x = Math.round(origX + dx);
          node.y = Math.round(origY + dy);
          el.style.left = `${node.x}px`;
          el.style.top = `${node.y}px`;
          redrawMapEdges(visibleNodes, visibleIds);
        }

        function onUp() {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          if (moved) saveState();
        }

        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });

      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        renameMapNode(node.id);
      });

      nodesWrap.appendChild(el);
    });

    applyMapTransform();
  }

  function redrawMapEdges(visibleNodes, visibleIds) {
    const edgesSvg = document.getElementById('mapsEdges');
    edgesSvg.innerHTML = '';
    const ns = 'http://www.w3.org/2000/svg';
    visibleNodes.forEach((node) => {
      if (!node.parentId || !visibleIds.has(node.parentId)) return;
      const parent = state.maps.nodes[node.parentId];
      if (!parent) return;
      const path = document.createElementNS(ns, 'path');
      const mx = (parent.x + node.x) / 2;
      path.setAttribute('d', `M ${parent.x} ${parent.y} C ${mx} ${parent.y}, ${mx} ${node.y}, ${node.x} ${node.y}`);
      path.setAttribute('class', 'map-edge');
      edgesSvg.appendChild(path);
    });
  }

  function applyMapTransform() {
    const stage = document.getElementById('mapsStage');
    stage.style.transform = `translate(${mapPan.x}px, ${mapPan.y}px) scale(${mapPan.zoom})`;
  }

  function fitMapToView() {
    const viewport = document.getElementById('mapsViewport');
    const focusNode = state.maps.nodes[state.maps.focusId] || state.maps.nodes[state.maps.rootId];
    if (!viewport || !focusNode) return;
    const rect = viewport.getBoundingClientRect();
    const vw = rect.width || 900;
    const vh = rect.height || 540;
    mapPan.zoom = 1;
    mapPan.x = Math.round(vw / 2 - focusNode.x);
    mapPan.y = Math.round(vh / 2 - focusNode.y);
    applyMapTransform();
  }

  function renameMapNode(nodeId) {
    const node = state.maps.nodes[nodeId];
    if (!node) return;
    const next = prompt('Rename branch:', node.label);
    if (next && next.trim()) {
      node.label = next.trim();
      saveState();
      renderMaps();
    }
  }

  function addMapChild(parentId) {
    const parent = state.maps.nodes[parentId];
    if (!parent) return;
    const label = prompt('New branch title:');
    if (!label || !label.trim()) return;
    const siblings = Object.values(state.maps.nodes).filter((n) => n.parentId === parentId).length;
    const angle = (siblings * 0.9) - 0.8;
    const dist = 210;
    const id = uid('node');
    state.maps.nodes[id] = {
      id,
      parentId,
      label: label.trim(),
      x: Math.round(parent.x + Math.cos(angle) * dist),
      y: Math.round(parent.y + Math.sin(angle) * dist),
    };
    state.maps.selectedId = id;
    saveState();
    renderMaps();
  }

  // ==================== RENDER: NOTES TAB ====================
  function renderNotes() {
    const query = (document.getElementById('noteSearchInput').value || '').toLowerCase().trim();
    const list = document.getElementById('notesList');
    list.innerHTML = '';

    if (state.notes.length > 0 && !state.notes.some((n) => n.id === state.activeNoteId)) {
      state.activeNoteId = state.notes[0].id;
    }

    const filtered = state.notes.filter(
      (n) =>
        !query ||
        n.title.toLowerCase().includes(query) ||
        (n.tag || '').toLowerCase().includes(query) ||
        n.body.toLowerCase().includes(query)
    );

    filtered.forEach((note) => {
      const li = document.createElement('li');
      li.className = `note-item${note.id === state.activeNoteId ? ' active' : ''}`;

      const ttl = document.createElement('div');
      ttl.className = 'note-item-title';
      ttl.textContent = note.title || 'Untitled Manuscript';

      const meta = document.createElement('div');
      meta.className = 'note-item-meta';
      const d = new Date(note.updatedAt || Date.now());
      const tag = document.createElement('span');
      tag.textContent = note.tag || 'untagged';
      const date = document.createElement('span');
      date.textContent = `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}`;
      meta.append(tag, date);

      li.append(ttl, meta);
      li.addEventListener('click', () => {
        state.activeNoteId = note.id;
        saveState();
        renderNotes();
      });
      list.appendChild(li);
    });

    const active = state.notes.find((n) => n.id === state.activeNoteId);
    const titleInp = document.getElementById('noteTitleInput');
    const tagInp = document.getElementById('noteTagInput');
    const bodyInp = document.getElementById('noteBodyInput');

    if (active) {
      titleInp.disabled = false;
      tagInp.disabled = false;
      bodyInp.disabled = false;
      titleInp.value = active.title;
      tagInp.value = active.tag || '';
      bodyInp.value = active.body;
      const words = active.body.trim() ? active.body.trim().split(/\s+/).length : 0;
      document.getElementById('noteWordCount').textContent = `${words} word${words === 1 ? '' : 's'}`;
    } else {
      titleInp.value = '';
      tagInp.value = '';
      bodyInp.value = '';
      titleInp.disabled = true;
      tagInp.disabled = true;
      bodyInp.disabled = true;
      document.getElementById('noteWordCount').textContent = '0 words';
    }
  }

  // ==================== RENDER: ME TAB ====================
  function renderMe() {
    document.getElementById('profileNameInput').value = state.profile.name || '';
    document.getElementById('profileBrandInput').value = state.profile.brand || 'NOCTURNE';
    document.getElementById('profileWaterGoal').value = state.profile.waterGoal || 8;
    document.getElementById('profileMoveGoal').value = state.profile.moveGoal || 30;
    document.getElementById('profileReadGoal').value = state.profile.readGoal || 20;
    document.getElementById('syncDbUrlInput').value = syncConfig.dbUrl || '';
    document.getElementById('syncKeyInput').value = syncConfig.syncKey || '';
  }

  // ==================== RENDER: TRAIN TAB ====================
  function playRestChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      [528, 660].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const t0 = ctx.currentTime + idx * 0.16;
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.08, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.36);
      });
    } catch {
      // Ignore audio errors if blocked by browser autoplay policy
    }
  }

  function renderRestTimerUI() {
    const mins = String(Math.floor(restTimer.remainingSec / 60)).padStart(2, '0');
    const secs = String(restTimer.remainingSec % 60).padStart(2, '0');
    document.getElementById('restTimerDisplay').textContent = `${mins}:${secs}`;
    const pct = restTimer.targetSec > 0 ? ((restTimer.targetSec - restTimer.remainingSec) / restTimer.targetSec) * 100 : 0;
    document.getElementById('restTimerBar').style.width = `${Math.min(100, Math.max(0, pct))}%`;
    document.getElementById('restTimerToggleBtn').textContent = restTimer.running ? 'Pause' : 'Start';
    document.querySelectorAll('#restTimerPresets [data-rest-sec]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.restSec) === restTimer.targetSec);
    });
  }

  function stopRestTimer() {
    if (restTimer.intervalId) {
      clearInterval(restTimer.intervalId);
      restTimer.intervalId = null;
    }
    restTimer.running = false;
  }

  function startRestTimer(seconds = null) {
    if (seconds !== null) {
      restTimer.targetSec = Math.max(90, seconds);
      restTimer.remainingSec = restTimer.targetSec;
    } else if (restTimer.remainingSec <= 0) {
      restTimer.remainingSec = restTimer.targetSec;
    }
    stopRestTimer();
    restTimer.running = true;
    renderRestTimerUI();
    restTimer.intervalId = setInterval(() => {
      restTimer.remainingSec = Math.max(0, restTimer.remainingSec - 1);
      renderRestTimerUI();
      if (restTimer.remainingSec === 0) {
        stopRestTimer();
        renderRestTimerUI();
        playRestChime();
        toast('Rest complete — next set.');
      }
    }, 1000);
  }

  function renderTrain() {
    const tr = state.training;
    const now = new Date();
    const currentWeekKey = formatDateKey(getWeekStart(now));
    const todayDayNum = now.getDay();

    // Auto-reset weekly set checkboxes if a day's stored weekKey is from an earlier week
    let migratedWeek = false;
    tr.plan.forEach((day) => {
      if (day.weekKey !== currentWeekKey) {
        day.weekKey = currentWeekKey;
        day.exercises.forEach((ex) => {
          ex.completedSets = Array(ex.sets).fill(false);
        });
        migratedWeek = true;
      }
    });
    if (migratedWeek) saveState();

    // Count unique days logged in current week
    const weekLoggedDays = new Set(
      tr.history
        .filter((h) => formatDateKey(getWeekStart(parseDateKey(h.date))) === currentWeekKey)
        .map((h) => h.dayKey)
    );

    document.getElementById('trainWeekAdherence').textContent = `${weekLoggedDays.size} / 7 this week`;
    document.getElementById('trainTotalSessions').textContent = `${tr.history.length} logged`;

    // Render 7-day strip
    const strip = document.getElementById('trainDayStrip');
    strip.innerHTML = '';
    tr.plan.forEach((day, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `train-day-btn${idx === tr.selectedDayIndex ? ' active' : ''}`;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(idx === tr.selectedDayIndex));

      const top = document.createElement('div');
      top.className = 'train-day-btn-top';

      const lbl = document.createElement('span');
      lbl.textContent = day.dayNum === todayDayNum ? `${day.short} · TODAY` : day.short;

      const dot = document.createElement('i');
      const isDoneWeek = weekLoggedDays.has(day.key);
      dot.className = `train-day-dot${isDoneWeek ? ' done' : day.dayNum === todayDayNum ? ' today' : ''}`;

      top.append(lbl, dot);

      const focus = document.createElement('div');
      focus.className = 'train-day-btn-focus';
      focus.textContent = day.shortFocus;

      btn.append(top, focus);
      btn.addEventListener('click', () => {
        tr.selectedDayIndex = idx;
        saveState();
        renderTrain();
      });
      strip.appendChild(btn);
    });

    // Selected Day Detail
    const dayPlan = tr.plan[tr.selectedDayIndex] || tr.plan[0];
    document.getElementById('trainDayEyebrow').textContent =
      `${dayPlan.short} · ${dayPlan.type === 'cycling' ? 'MORNING CYCLING & RECOVERY' : 'GYM SESSION'}`;
    document.getElementById('trainDayTitle').textContent = dayPlan.title;
    document.getElementById('trainDurationBadge').textContent = dayPlan.duration;
    document.getElementById('trainWarmupText').textContent = dayPlan.warmup;
    document.getElementById('trainCooldownText').textContent = dayPlan.cooldown;
    document.getElementById('trainSessionMinutes').value = String(dayPlan.defaultMin || 95);

    const exList = document.getElementById('trainExercisesList');
    exList.innerHTML = '';

    dayPlan.exercises.forEach((ex) => {
      if (!Array.isArray(ex.completedSets) || ex.completedSets.length !== ex.sets) {
        ex.completedSets = Array(ex.sets).fill(false);
      }
      const allDone = ex.completedSets.every(Boolean);

      const li = document.createElement('li');
      li.className = `train-ex-card${allDone ? ' all-done' : ''}`;

      const top = document.createElement('div');
      top.className = 'train-ex-top';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'train-ex-title-wrap';

      const cat = document.createElement('span');
      cat.className = 'tag-badge';
      cat.textContent = ex.category;

      const name = document.createElement('span');
      name.className = 'train-ex-name';
      name.textContent = ex.name;

      titleWrap.append(cat, name);

      const meta = document.createElement('div');
      meta.className = 'train-ex-meta';
      const scheme = document.createElement('span');
      scheme.textContent = `${ex.sets}×${ex.reps} · ${ex.restSec}s rest`;

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'row-del';
      del.style.opacity = '0.7';
      del.textContent = '×';
      del.title = 'Remove exercise';
      del.addEventListener('click', () => {
        dayPlan.exercises = dayPlan.exercises.filter((x) => x.id !== ex.id);
        saveState();
        renderTrain();
      });

      meta.append(scheme, del);
      top.append(titleWrap, meta);

      const cue = document.createElement('p');
      cue.className = 'train-ex-cue';
      cue.textContent = ex.cue || 'Controlled tempo, full range of motion.';

      const bottom = document.createElement('div');
      bottom.className = 'train-ex-bottom';

      const setsRow = document.createElement('div');
      setsRow.className = 'train-sets-row';
      ex.completedSets.forEach((done, sIdx) => {
        const sBtn = document.createElement('button');
        sBtn.type = 'button';
        sBtn.className = `set-pill${done ? ' done' : ''}`;
        sBtn.textContent = `S${sIdx + 1}`;
        sBtn.addEventListener('click', () => {
          ex.completedSets[sIdx] = !ex.completedSets[sIdx];
          saveState();
          renderTrain();
        });
        setsRow.appendChild(sBtn);
      });

      const rightInputs = document.createElement('div');
      rightInputs.className = 'train-ex-right-inputs';

      const loadInp = document.createElement('input');
      loadInp.type = 'text';
      loadInp.className = 'train-load-input';
      loadInp.value = ex.load || '';
      loadInp.placeholder = dayPlan.type === 'cycling' ? 'km / pace' : 'load (e.g. BW / 8kg)';
      loadInp.addEventListener('input', (e) => {
        ex.load = e.target.value;
        saveState();
      });

      const restBtn = document.createElement('button');
      restBtn.type = 'button';
      restBtn.className = 'pill-btn';
      restBtn.textContent = `⏱ ${ex.restSec}s`;
      restBtn.title = `Start ${ex.restSec}s rest timer`;
      restBtn.addEventListener('click', () => startRestTimer(ex.restSec));

      rightInputs.append(loadInp, restBtn);
      bottom.append(setsRow, rightInputs);
      li.append(top, cue, bottom);
      exList.appendChild(li);
    });

    // Metrics
    document.getElementById('metricWeightInput').value = tr.metrics.weightKg ?? 58.0;
    document.getElementById('metricPullupsInput').value = tr.metrics.pullupsMax ?? 6;
    document.getElementById('metricPlankInput').value = tr.metrics.plankSec ?? 60;
    document.getElementById('metricRideInput').value = tr.metrics.rideKm ?? 18;
    document.getElementById('trainMetricsUpdated').textContent = `${Number(tr.metrics.weightKg || 58).toFixed(1)} kg · 5'8"`;

    // History
    document.querySelectorAll('#trainHistoryFilters [data-history-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.historyFilter === tr.historyFilter);
    });
    const histList = document.getElementById('trainHistoryList');
    histList.innerHTML = '';
    const filteredHist = tr.history.filter(
      (h) => tr.historyFilter === 'all' || h.type === tr.historyFilter
    );

    if (filteredHist.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'hint-text';
      empty.textContent = 'No completed workouts logged yet. Check your sets and press Complete & Log Workout.';
      histList.appendChild(empty);
    } else {
      filteredHist.forEach((item) => {
        const li = document.createElement('li');
        li.className = 'train-history-item';

        const head = document.createElement('div');
        head.className = 'train-history-head';

        const ttl = document.createElement('span');
        ttl.className = 'train-history-title';
        ttl.textContent = `${item.dayLabel} — ${item.title}`;

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'row-del';
        del.style.opacity = '0.7';
        del.textContent = '×';
        del.title = 'Delete entry';
        del.addEventListener('click', () => {
          tr.history = tr.history.filter((x) => x.id !== item.id);
          saveState();
          renderTrain();
        });
        head.append(ttl, del);

        const meta = document.createElement('div');
        meta.className = 'train-history-meta';
        meta.textContent = `${item.date} · ${item.minutes} min · ${item.completedSets}/${item.totalSets} sets · ${item.completedExercises}/${item.totalExercises} exercises`;

        li.append(head, meta);

        if (item.note) {
          const noteEl = document.createElement('p');
          noteEl.className = 'train-history-note';
          noteEl.textContent = item.note;
          li.appendChild(noteEl);
        }

        histList.appendChild(li);
      });
    }

    renderRestTimerUI();
  }

  // ==================== MASTER RENDER ====================
  function renderAll() {
    renderTopbar();
    renderToday();
    if (activeTab === 'week') renderWeek();
    if (activeTab === 'train') renderTrain();
    if (activeTab === 'year') renderYear();
    if (activeTab === 'maps') renderMaps();
    if (activeTab === 'notes') renderNotes();
    if (activeTab === 'me') renderMe();
  }

  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const isMatch = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
    renderAll();
    if (tabName === 'maps') {
      requestAnimationFrame(fitMapToView);
    }
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Tabs
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.getElementById('brandHome').addEventListener('click', () => switchTab('today'));

    // Clear Your Head
    document.getElementById('sortBrainDumpBtn').addEventListener('click', () => {
      const box = document.getElementById('brainDumpInput');
      const lines = box.value.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length === 0) return;

      let schedCount = 0;
      let listCount = 0;
      const now = new Date();
      lines.forEach((line) => {
        const res = parseNaturalInput(line, now);
        if (!res) return;
        if (res.kind === 'schedule') {
          state.schedule.push(res.item);
          schedCount++;
        } else {
          state.inbox.unshift(res.item);
          listCount++;
        }
      });

      box.value = '';
      saveState();
      renderAll();
      toast(`Sorted ${schedCount} scheduled · ${listCount} to The List`);
    });

    // Add to Today's Plan
    document.getElementById('addPlanForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('addPlanInput');
      const raw = inp.value.trim();
      if (!raw) return;
      const res = parseNaturalInput(raw, new Date());
      if (res && res.kind === 'schedule') {
        state.schedule.push(res.item);
      } else if (res) {
        state.schedule.push({
          id: uid('blk'),
          title: res.item.text,
          date: formatDateKey(new Date()),
          hour: 12,
          minute: 0,
          repeatDays: [],
          repeatLabel: '',
          doneDates: {},
        });
      }
      inp.value = '';
      saveState();
      renderAll();
    });

    // Add to The List
    document.getElementById('addInboxForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('addInboxInput');
      const txt = inp.value.trim();
      if (!txt) return;
      state.inbox.unshift({ id: uid('tsk'), text: txt, tag: 'ONCE', done: false });
      inp.value = '';
      saveState();
      renderInbox();
    });

    // Water buttons
    document.getElementById('waterIncBtn').addEventListener('click', () => {
      const k = formatDateKey(new Date());
      const rec = getDayRecord(k);
      rec.water = Math.min(20, rec.water + 1);
      saveState();
      renderVitals(k, rec);
    });
    document.getElementById('waterDecBtn').addEventListener('click', () => {
      const k = formatDateKey(new Date());
      const rec = getDayRecord(k);
      rec.water = Math.max(0, rec.water - 1);
      saveState();
      renderVitals(k, rec);
    });

    // Sleep buttons
    document.getElementById('sleepIncBtn').addEventListener('click', () => {
      const k = formatDateKey(new Date());
      const rec = getDayRecord(k);
      rec.sleep = Math.min(16, Math.round((rec.sleep + 0.5) * 10) / 10);
      saveState();
      renderVitals(k, rec);
    });
    document.getElementById('sleepDecBtn').addEventListener('click', () => {
      const k = formatDateKey(new Date());
      const rec = getDayRecord(k);
      rec.sleep = Math.max(0, Math.round((rec.sleep - 0.5) * 10) / 10);
      saveState();
      renderVitals(k, rec);
    });

    // Move buttons
    document.querySelectorAll('[data-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.move);
        const k = formatDateKey(new Date());
        const rec = getDayRecord(k);
        rec.move = Math.max(0, rec.move + delta);
        saveState();
        renderVitals(k, rec);
      });
    });

    // Reading buttons & book title
    document.querySelectorAll('[data-read]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.read);
        const k = formatDateKey(new Date());
        const rec = getDayRecord(k);
        rec.readingPages = Math.max(0, rec.readingPages + delta);
        saveState();
        renderVitals(k, rec);
      });
    });
    document.getElementById('readingBookInput').addEventListener('input', (e) => {
      state.profile.bookTitle = e.target.value;
      saveState();
    });

    // Add Habit
    document.getElementById('addHabitForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('addHabitInput');
      const name = inp.value.trim();
      if (!name) return;
      state.habits.push({ id: uid('hab'), name, logs: {} });
      inp.value = '';
      saveState();
      renderToday();
    });

    // Add Streak
    document.getElementById('addStreakForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('addStreakInput');
      const title = inp.value.trim();
      if (!title) return;
      state.streaks.push({
        id: uid('str'),
        title,
        startDate: formatDateKey(new Date()),
        goalDays: 30,
        bestDays: 0,
      });
      inp.value = '';
      saveState();
      renderStreaks(new Date());
    });

    // Journal
    document.getElementById('journalForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('journalInput');
      const text = inp.value.trim();
      if (!text) return;
      state.journal.unshift({
        id: uid('jrn'),
        date: formatDateKey(new Date()),
        text,
      });
      inp.value = '';
      saveState();
      renderJournal();
      toast('Entry recorded.');
    });

    // Week navigation & quick add
    document.getElementById('prevWeekBtn').addEventListener('click', () => {
      weekOffset--;
      renderWeek();
    });
    document.getElementById('nextWeekBtn').addEventListener('click', () => {
      weekOffset++;
      renderWeek();
    });
    document.getElementById('thisWeekBtn').addEventListener('click', () => {
      weekOffset = 0;
      renderWeek();
    });
    document.getElementById('weekQuickForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('weekQuickInput');
      const raw = inp.value.trim();
      if (!raw) return;
      const res = parseNaturalInput(raw, new Date());
      if (res && res.kind === 'schedule') {
        state.schedule.push(res.item);
        toast(`Scheduled "${res.item.title}"`);
      } else if (res) {
        state.inbox.unshift(res.item);
        toast(`Added "${res.item.text}" to The List`);
      }
      inp.value = '';
      saveState();
      renderAll();
    });

    // Block Modal
    document.querySelectorAll('#modalRepeatPresets [data-repeat-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.repeatPreset;
        if (preset === 'none') {
          modalRepeatDays = new Set();
        } else if (preset === 'daily') {
          modalRepeatDays = new Set([0, 1, 2, 3, 4, 5, 6]);
        } else if (preset === 'weekdays') {
          modalRepeatDays = new Set([1, 2, 3, 4, 5]);
        } else if (preset === 'weekly') {
          const dateVal = document.getElementById('modalBlockDate').value || formatDateKey(new Date());
          modalRepeatDays = new Set([parseDateKey(dateVal).getDay()]);
        }
        syncModalRepeatUI();
      });
    });

    document.querySelectorAll('#modalRepeatDays [data-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = Number(btn.dataset.day);
        if (modalRepeatDays.has(d)) modalRepeatDays.delete(d);
        else modalRepeatDays.add(d);
        syncModalRepeatUI();
      });
    });

    document.getElementById('modalBlockEndHour').addEventListener('change', (e) => {
      document.getElementById('modalBlockEndMinute').disabled = e.target.value === '';
    });

    function ensureEndAfterStart() {
      const endHourEl = document.getElementById('modalBlockEndHour');
      if (endHourEl.value === '') return;
      const startTotal = Number(document.getElementById('modalBlockHour').value) * 60 + Number(document.getElementById('modalBlockMinute').value);
      const endTotal = Number(endHourEl.value) * 60 + Number(document.getElementById('modalBlockEndMinute').value);
      if (endTotal <= startTotal) {
        const bumped = Math.min((DAY_END_HOUR + 1) * 60, startTotal + 30);
        endHourEl.value = String(Math.floor(bumped / 60));
        document.getElementById('modalBlockEndMinute').value = String(bumped % 60);
      }
    }
    document.getElementById('modalBlockHour').addEventListener('change', ensureEndAfterStart);
    document.getElementById('modalBlockMinute').addEventListener('change', ensureEndAfterStart);

    document.getElementById('closeBlockModalBtn').addEventListener('click', closeBlockModal);
    document.getElementById('blockModal').addEventListener('click', (e) => {
      if (e.target.id === 'blockModal') closeBlockModal();
    });
    document.getElementById('blockModalForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const title = document.getElementById('modalBlockTitle').value.trim();
      const date = document.getElementById('modalBlockDate').value;
      const parsedHour = Number(document.getElementById('modalBlockHour').value);
      const hour = Math.max(DAY_START_HOUR, Math.min(DAY_END_HOUR, Number.isNaN(parsedHour) ? 9 : parsedHour));
      const parsedMin = Number(document.getElementById('modalBlockMinute').value);
      const minute = Number.isNaN(parsedMin) ? 0 : parsedMin;

      const endHourRaw = document.getElementById('modalBlockEndHour').value;
      let endHour = null;
      let endMinute = 0;
      if (endHourRaw !== '') {
        const rawEndTotal = Number(endHourRaw) * 60 + Number(document.getElementById('modalBlockEndMinute').value || 0);
        const startTotal = hour * 60 + minute;
        const validEndTotal = Math.max(startTotal + 15, Math.min((DAY_END_HOUR + 1) * 60, rawEndTotal));
        endHour = Math.floor(validEndTotal / 60);
        endMinute = validEndTotal % 60;
      }

      const repeatDays = Array.from(modalRepeatDays);
      const repeatLabel = formatRepeatLabel(repeatDays);
      if (!title) return;

      if (editingBlockId) {
        const blk = state.schedule.find((b) => b.id === editingBlockId);
        if (blk) {
          blk.title = title;
          blk.date = date;
          blk.hour = hour;
          blk.minute = minute;
          blk.endHour = endHour;
          blk.endMinute = endMinute;
          blk.repeatDays = repeatDays;
          blk.repeatLabel = repeatLabel;
        }
      } else {
        state.schedule.push({
          id: uid('blk'),
          title,
          date,
          hour,
          minute,
          endHour,
          endMinute,
          repeatDays,
          repeatLabel,
          doneDates: {},
        });
      }
      saveState();
      closeBlockModal();
      renderAll();
    });
    document.getElementById('modalDeleteBlockBtn').addEventListener('click', () => {
      if (!editingBlockId) return;
      state.schedule = state.schedule.filter((b) => b.id !== editingBlockId);
      saveState();
      closeBlockModal();
      renderAll();
    });
    document.getElementById('modalToggleDoneBtn').addEventListener('click', (e) => {
      if (!editingBlockId) return;
      const dateKey = e.currentTarget.dataset.dateKey || formatDateKey(new Date());
      toggleBlockDoneOnDate(editingBlockId, dateKey);
      closeBlockModal();
    });

    // 2027 Tab
    document.getElementById('yearVisionInput').addEventListener('input', (e) => {
      state.year.vision = e.target.value;
      saveState();
    });
    document.getElementById('addGoalForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = document.getElementById('addGoalInput');
      const title = inp.value.trim();
      if (!title) return;
      state.year.goals.push({ id: uid('gol'), title, done: false });
      inp.value = '';
      saveState();
      renderYear();
    });
    document.getElementById('wheelEditCurrentBtn').addEventListener('click', () => {
      wheelEditMode = 'current';
      document.getElementById('wheelEditCurrentBtn').classList.add('active');
      document.getElementById('wheelEditTargetBtn').classList.remove('active');
      renderLifeWheel();
    });
    document.getElementById('wheelEditTargetBtn').addEventListener('click', () => {
      wheelEditMode = 'target';
      document.getElementById('wheelEditTargetBtn').classList.add('active');
      document.getElementById('wheelEditCurrentBtn').classList.remove('active');
      renderLifeWheel();
    });
    document.getElementById('copyVisionPromptBtn').addEventListener('click', async () => {
      const { axes, current, target } = state.year.wheel;
      const wheelSummary = axes.map((a, i) => `- ${a}: ${current[i]}/10 -> target ${target[i]}/10`).join('\n');
      const goalsSummary = state.year.goals.map((g) => `- [${g.done ? 'x' : ' '}] ${g.title}`).join('\n');
      const summary = `2027 VISION (${state.profile.name})\n${state.year.vision}\n\nLIFE WHEEL\n${wheelSummary}\n\nANNUAL GOALS\n${goalsSummary}`;
      try {
        await navigator.clipboard.writeText(summary);
        toast('2027 summary copied to clipboard.');
      } catch {
        toast('Summary ready (clipboard permission blocked).');
      }
    });

    // Maps Pan/Zoom & Buttons
    const viewport = document.getElementById('mapsViewport');
    viewport.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const origX = mapPan.x;
      const origY = mapPan.y;

      function onMove(ev) {
        mapPan.x = origX + (ev.clientX - startX);
        mapPan.y = origY + (ev.clientY - startY);
        applyMapTransform();
      }
      function onUp() {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      }
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    viewport.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.08 : 0.92;
        mapPan.zoom = Math.min(2.2, Math.max(0.4, mapPan.zoom * factor));
        applyMapTransform();
      },
      { passive: false }
    );

    document.getElementById('mapZoomInBtn').addEventListener('click', () => {
      mapPan.zoom = Math.min(2.2, mapPan.zoom + 0.15);
      applyMapTransform();
    });
    document.getElementById('mapZoomOutBtn').addEventListener('click', () => {
      mapPan.zoom = Math.max(0.4, mapPan.zoom - 0.15);
      applyMapTransform();
    });
    document.getElementById('mapFitBtn').addEventListener('click', fitMapToView);
    document.getElementById('mapAddChildBtn').addEventListener('click', () => {
      addMapChild(state.maps.selectedId || state.maps.focusId);
    });
    document.getElementById('mapRenameNodeBtn').addEventListener('click', () => {
      renameMapNode(state.maps.selectedId || state.maps.focusId);
    });
    document.getElementById('mapDrillBtn').addEventListener('click', () => {
      const sel = state.maps.selectedId;
      if (!sel || !state.maps.nodes[sel]) return;
      state.maps.focusId = sel;
      saveState();
      renderMaps();
      fitMapToView();
    });
    document.getElementById('mapDeleteNodeBtn').addEventListener('click', () => {
      const sel = state.maps.selectedId;
      if (!sel || sel === state.maps.rootId) {
        toast('Root node cannot be deleted.');
        return;
      }
      const toDelete = new Set();
      function mark(id) {
        toDelete.add(id);
        Object.values(state.maps.nodes).forEach((n) => {
          if (n.parentId === id) mark(n.id);
        });
      }
      mark(sel);
      toDelete.forEach((id) => delete state.maps.nodes[id]);
      if (toDelete.has(state.maps.focusId)) state.maps.focusId = state.maps.rootId;
      state.maps.selectedId = state.maps.focusId;
      saveState();
      renderMaps();
    });

    // Notes
    document.getElementById('noteSearchInput').addEventListener('input', renderNotes);
    document.getElementById('newNoteBtn').addEventListener('click', () => {
      const n = {
        id: uid('note'),
        title: 'Untitled Entry',
        tag: '',
        body: '',
        updatedAt: Date.now(),
      };
      state.notes.unshift(n);
      state.activeNoteId = n.id;
      saveState();
      renderNotes();
      document.getElementById('noteTitleInput').focus();
    });
    document.getElementById('noteTitleInput').addEventListener('input', (e) => {
      const n = state.notes.find((x) => x.id === state.activeNoteId);
      if (!n) return;
      n.title = e.target.value;
      n.updatedAt = Date.now();
      saveState();
    });
    document.getElementById('noteTagInput').addEventListener('input', (e) => {
      const n = state.notes.find((x) => x.id === state.activeNoteId);
      if (!n) return;
      n.tag = e.target.value;
      n.updatedAt = Date.now();
      saveState();
    });
    document.getElementById('noteBodyInput').addEventListener('input', (e) => {
      const n = state.notes.find((x) => x.id === state.activeNoteId);
      if (!n) return;
      n.body = e.target.value;
      n.updatedAt = Date.now();
      const words = n.body.trim() ? n.body.trim().split(/\s+/).length : 0;
      document.getElementById('noteWordCount').textContent = `${words} word${words === 1 ? '' : 's'}`;
      saveState();
    });
    document.getElementById('deleteNoteBtn').addEventListener('click', () => {
      if (!state.activeNoteId) return;
      state.notes = state.notes.filter((n) => n.id !== state.activeNoteId);
      state.activeNoteId = state.notes[0] ? state.notes[0].id : null;
      saveState();
      renderNotes();
    });

    // Me / Profile / Export / Import
    document.getElementById('saveProfileBtn').addEventListener('click', () => {
      const name = document.getElementById('profileNameInput').value.trim() || 'Alex';
      const brand = document.getElementById('profileBrandInput').value.trim() || 'NOCTURNE';
      state.profile.name = name;
      state.profile.brand = brand;
      state.profile.waterGoal = Math.max(1, Number(document.getElementById('profileWaterGoal').value) || 8);
      state.profile.moveGoal = Math.max(5, Number(document.getElementById('profileMoveGoal').value) || 30);
      state.profile.readGoal = Math.max(1, Number(document.getElementById('profileReadGoal').value) || 20);
      if (state.maps.nodes.root) {
        state.maps.nodes.root.label = `${name.toUpperCase()}'S 2027 FOCUS`;
      }
      saveState();
      renderAll();
      toast('Profile calibrated.');
    });

    function triggerExport() {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nocturne-planner-${formatDateKey(new Date())}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('Backup exported.');
    }

    document.getElementById('quickExportBtn').addEventListener('click', triggerExport);
    document.getElementById('exportDataBtn').addEventListener('click', triggerExport);

    document.getElementById('importDataInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (parsed && parsed.profile && parsed.days) {
            state = ensureStateIntegrity(parsed);
            saveState();
            renderAll();
            toast('Backup imported.');
          } else {
            toast('Invalid backup format.');
          }
        } catch {
          toast('Could not read JSON file.');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    document.getElementById('loadDemoBtn').addEventListener('click', () => {
      state = createDemoState();
      saveState();
      renderAll();
      toast('Curated demo data restored.');
    });

    document.getElementById('clearAllDataBtn').addEventListener('click', () => {
      if (!confirm('Clear all planner data to a blank slate?')) return;
      state = createEmptyState();
      saveState();
      renderAll();
      toast('Cleared to blank slate.');
    });

    // Train Tab Events
    document.querySelectorAll('#restTimerPresets [data-rest-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        stopRestTimer();
        restTimer.targetSec = Number(btn.dataset.restSec) || 90;
        restTimer.remainingSec = restTimer.targetSec;
        renderRestTimerUI();
      });
    });

    document.getElementById('restTimerToggleBtn').addEventListener('click', () => {
      if (restTimer.running) {
        stopRestTimer();
        renderRestTimerUI();
      } else {
        startRestTimer();
      }
    });

    document.getElementById('restTimerResetBtn').addEventListener('click', () => {
      stopRestTimer();
      restTimer.remainingSec = restTimer.targetSec;
      renderRestTimerUI();
    });

    document.getElementById('trainResetDayBtn').addEventListener('click', () => {
      const dayPlan = state.training.plan[state.training.selectedDayIndex];
      if (!dayPlan) return;
      dayPlan.exercises.forEach((ex) => {
        ex.completedSets = Array(ex.sets).fill(false);
      });
      saveState();
      renderTrain();
      toast(`Reset sets for ${dayPlan.short}.`);
    });

    document.getElementById('trainAddExerciseForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const nameInp = document.getElementById('trainAddNameInput');
      const schemeInp = document.getElementById('trainAddSchemeInput');
      const catSel = document.getElementById('trainAddCategorySelect');
      const name = nameInp.value.trim();
      if (!name) return;

      const rawScheme = schemeInp.value.trim() || '3×12';
      const match = rawScheme.match(/^(\d+)\s*[x×]\s*(.+)$/i);
      const sets = match ? Math.max(1, Math.min(8, parseInt(match[1], 10))) : 3;
      const reps = match ? match[2].trim() : rawScheme;

      const dayPlan = state.training.plan[state.training.selectedDayIndex];
      dayPlan.exercises.push(
        makeExercise(name, catSel.value || 'BACK', sets, reps, 90, 'Controlled form, ≥90s rest between sets.')
      );
      nameInp.value = '';
      schemeInp.value = '';
      saveState();
      renderTrain();
    });

    document.getElementById('trainCompleteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const tr = state.training;
      const dayPlan = tr.plan[tr.selectedDayIndex];
      if (!dayPlan) return;

      const minutes = Math.max(10, Math.min(240, Number(document.getElementById('trainSessionMinutes').value) || dayPlan.defaultMin || 95));
      const noteInp = document.getElementById('trainSessionNote');
      const note = noteInp.value.trim();

      let totalSets = 0;
      let completedSets = 0;
      let completedExercises = 0;
      dayPlan.exercises.forEach((ex) => {
        const setsArr = Array.isArray(ex.completedSets) ? ex.completedSets : [];
        totalSets += ex.sets;
        const doneCount = setsArr.filter(Boolean).length;
        completedSets += doneCount;
        if (doneCount === ex.sets && ex.sets > 0) completedExercises++;
      });

      const todayKey = formatDateKey(new Date());
      tr.history.unshift({
        id: uid('wrk'),
        date: todayKey,
        dayKey: dayPlan.key,
        dayLabel: dayPlan.short,
        type: dayPlan.type,
        title: dayPlan.title,
        completedExercises,
        totalExercises: dayPlan.exercises.length,
        completedSets,
        totalSets,
        minutes,
        note,
      });

      // Sync active training minutes into Today's Move tracker
      const dayRec = getDayRecord(todayKey);
      dayRec.move = (Number(dayRec.move) || 0) + minutes;

      noteInp.value = '';
      saveState();
      renderAll();
      toast(`Logged ${dayPlan.short} (${minutes}m) & synced to Move.`);
    });

    document.getElementById('saveTrainMetricsBtn').addEventListener('click', () => {
      const m = state.training.metrics;
      m.weightKg = Number(document.getElementById('metricWeightInput').value) || 58.0;
      m.pullupsMax = Math.max(0, Number(document.getElementById('metricPullupsInput').value) || 0);
      m.plankSec = Math.max(0, Number(document.getElementById('metricPlankInput').value) || 0);
      m.rideKm = Math.max(0, Number(document.getElementById('metricRideInput').value) || 0);
      saveState();
      renderTrain();
      toast('Physique benchmarks updated.');
    });

    document.querySelectorAll('#trainHistoryFilters [data-history-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.training.historyFilter = btn.dataset.historyFilter;
        saveState();
        renderTrain();
      });
    });

    // Live Cloud Sync Events
    document.getElementById('syncStatusBadge').addEventListener('click', () => switchTab('me'));

    document.getElementById('syncConnectBtn').addEventListener('click', () => {
      const dbUrl = normalizeDbUrl(document.getElementById('syncDbUrlInput').value);
      const syncKey = document.getElementById('syncKeyInput').value.trim();
      if (!dbUrl || !dbUrl.startsWith('https://')) {
        toast('Enter a valid https:// Firebase Database URL.');
        return;
      }
      if (!syncKey || syncKey.length < 4) {
        toast('Enter a Sync Passkey (at least 4 characters).');
        return;
      }
      syncConfig.dbUrl = dbUrl;
      syncConfig.syncKey = syncKey;
      syncConfig.enabled = true;
      saveSyncConfig();
      startCloudStream();
      toast('Live real-time sync connected.');
    });

    document.getElementById('syncDisconnectBtn').addEventListener('click', () => {
      syncConfig.enabled = false;
      syncConfig.pendingPush = false;
      saveSyncConfig();
      stopCloudStream();
      updateSyncBadge('Local', '');
      toast('Switched to local-only storage.');
    });

    document.getElementById('syncPushNowBtn').addEventListener('click', () => {
      const dbUrl = normalizeDbUrl(document.getElementById('syncDbUrlInput').value);
      const syncKey = document.getElementById('syncKeyInput').value.trim();
      if (dbUrl && syncKey) {
        syncConfig.dbUrl = dbUrl;
        syncConfig.syncKey = syncKey;
        syncConfig.enabled = true;
        saveSyncConfig();
      }
      pushCloudState(true);
    });

    document.getElementById('syncPullNowBtn').addEventListener('click', () => {
      const dbUrl = normalizeDbUrl(document.getElementById('syncDbUrlInput').value);
      const syncKey = document.getElementById('syncKeyInput').value.trim();
      if (dbUrl && syncKey) {
        syncConfig.dbUrl = dbUrl;
        syncConfig.syncKey = syncKey;
        saveSyncConfig();
      }
      pullCloudState(true);
    });

    window.addEventListener('online', () => {
      if (syncConfig.enabled) {
        if (syncConfig.pendingPush) pushCloudState(false);
        startCloudStream();
      }
    });
  }

  // ==================== INIT ====================
  bindEvents();
  renderAll();
  if (syncConfig.enabled && getCloudEndpoint()) {
    startCloudStream();
  } else {
    updateSyncBadge('Local', '');
  }
  if ('serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  setInterval(renderTopbar, 30000);
})();
