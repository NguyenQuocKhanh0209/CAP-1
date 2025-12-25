import asyncHandler from 'express-async-handler';
import { Habit, HabitTracking, HabitTemplate, HabitSubTracking, HabitGoal, HabitReminder } from '../models/Habit.js';
import { UserAnalysis, HabitSuggestion } from '../models/Survey.js';
import achievementService from '../services/achievementService.js';
// ==================== CRUD Operations ====================

const getUserHabits = asyncHandler(async (req, res) => {
  const userId = req.user.id;

  const habits = await Habit.find({ userId, isActive: true })
    .sort({ order: 1, createdAt: -1 })
    .populate('suggestionId');

  // Calculate today's progress for each habit
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const habitsWithProgress = await Promise.all(habits.map(async (habit) => {
    const todayTracking = await HabitTracking.findOne({
      userId,
      habitId: habit._id,
      date: today
    });

    return {
      ...habit.toObject(),
      todayStatus: todayTracking ? todayTracking.status : 'pending',
      todayCompleted: todayTracking ? todayTracking.status === 'completed' : false
    };
  }));

  res.json({
    success: true,
    habits: habitsWithProgress
  });
});


const getHabitById = asyncHandler(async (req, res) => {
  const { habitId } = req.params;   
  const userId = req.user.id;

  // Validate habitId format (if using MongoDB ObjectId)
  if (!habitId.match(/^[0-9a-fA-F]{24}$/)) {
    return res.status(400).json({
      success: false, 
      message: 'Invalid habit ID format'
    });
  }

  // Find habit with populate
  const habit = await Habit.findOne({ 
    _id: habitId, 
    userId, 
    isActive: true 
  }).populate('suggestionId');

  if (!habit) {
    return res.status(404).json({
      success: false, 
      message: 'Habit not found'
    });
  }

  // Calculate today's progress (similar to getUserHabits)
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const todayTracking = await HabitTracking.findOne({
    userId,
    habitId: habit._id,
    date: today
  });

  // Build response with today's status
  const habitWithProgress = {
    ...habit.toObject(),
    todayStatus: todayTracking ? todayTracking.status : 'pending',
    todayCompleted: todayTracking ? todayTracking.status === 'completed' : false,
    todayCount: todayTracking?.count || 0, // For count-based tracking
  };

  res.json({
    success: true,
    habit: habitWithProgress
  });
});

//     Create new habit
const createHabit = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const {
    name,
    description,
    icon,
    color,
    frequency,
    customFrequency,

    category,
    habitType,
    startDate,
    endDate,
    trackingMode,
    targetCount,
    unit,

    isFromSuggestion,
    suggestionId
  } = req.body;

  // Validate bắt buộc
  if (!name || !category) {
    return res.status(400).json({
      success: false,
      message: 'Name and category are required.'
    });
  }

  // Validate cho trackingMode
  if (!['check', 'count'].includes(trackingMode || 'check')) {
    return res.status(400).json({
      success: false,
      message: 'trackingMode must be "check" or "count".'
    });
  }

  // Nếu là count mà không có targetCount -> lỗi
  if (trackingMode === 'count' && !targetCount) {
    return res.status(400).json({
      success: false,
      message: 'Please provide targetCount for "count" tracking habits.'
    });
  }

  // Lấy số thứ tự của habit để sắp xếp UI
  const habitCount = await Habit.countDocuments({ userId, isActive: true });

  // Tạo habit mới
  const newHabit = new Habit({
    userId,
    name,
    description,
    icon: icon,
    color: color,
    frequency: frequency || 'daily',
    customFrequency,

    category,
    habitType: habitType || 'build',

    // Tracking logic
    trackingMode: trackingMode || 'check',
    targetCount: trackingMode === 'count' ? targetCount : 1,
    unit: trackingMode === 'count' ? unit || '' : '',

    startDate: startDate || Date.now(),
    endDate,

    isFromSuggestion: isFromSuggestion || false,
    suggestionId,
    order: habitCount
  });

  await newHabit.save();

  // Cập nhật template (nếu có)
  if (suggestionId) {
    await HabitTemplate.findByIdAndUpdate(suggestionId, {
      $inc: { usageCount: 1 }
    });
  }

  return res.status(201).json({
    success: true,
    message: 'Habit created successfully',
    habit: newHabit
  });
});


//    Update habit
const updateHabit = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;

  const habit = await Habit.findOne({ _id: habitId, userId });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Không tìm thấy thói quen'
    });
  }

  const allowedUpdates = [
    'name', 'description', 'icon', 'color',
    'frequency', 'customFrequency',
    'category', 'habitType',
    // 'trackingMode', // Không cho sửa trackingMode
    'targetCount', 'unit',
    'startDate', 'endDate',
    'isActive',
  ];

  const body = req.body || {};
  const updates = {};
  allowedUpdates.forEach(field => {
    if (body[field] !== undefined) {
      updates[field] = body[field];
    }
  });

  //  Kiểm tra nếu user cố đổi trackingMode
  if (body.trackingMode !== undefined && body.trackingMode !== habit.trackingMode) {
    return res.status(400).json({
      success: false,
      message: 'Không thể thay đổi chế độ theo dõi sau khi tạo thói quen',
      currentMode: habit.trackingMode === 'check' ? 'Đánh dấu' : 'Đếm số lần',
      hint: 'Chế độ theo dõi đã bị khóa để tránh xung đột dữ liệu. Vui lòng tạo thói quen mới nếu cần chế độ khác.'
    });
  }

  //  Sử dụng trackingMode hiện tại
  const trackingMode = habit.trackingMode || 'check';

  // Frequency/customFrequency consistency
  if (updates.frequency) {
    const freq = updates.frequency;
    if (!['daily', 'weekly', 'monthly', 'custom'].includes(freq)) {
      return res.status(400).json({ 
        success: false, 
        message: 'Tần suất phải là daily, weekly, monthly hoặc custom' 
      });
    }
    if (freq !== 'custom') {
      updates.customFrequency = undefined;
    } else {
      if (body.customFrequency === undefined && habit.customFrequency === undefined) {
        return res.status(400).json({ 
          success: false, 
          message: 'Cần nhập tần suất tùy chỉnh khi chọn chế độ custom' 
        });
      }
    }
  } else if (updates.customFrequency !== undefined) {
    const effFreq = updates.frequency || habit.frequency;
    if (effFreq !== 'custom') {
      return res.status(400).json({ 
        success: false, 
        message: 'Chỉ có thể đặt tần suất tùy chỉnh khi chế độ là custom' 
      });
    }
  }

  // Date validations
  if (updates.startDate && updates.endDate) {
    const s = new Date(updates.startDate);
    const e = new Date(updates.endDate);
    if (!isNaN(s) && !isNaN(e) && s > e) {
      return res.status(400).json({ 
        success: false, 
        message: 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc' 
      });
    }
  }

  //  Enforce rules dựa trên trackingMode
  if (trackingMode === 'check') {
    // Không cho sửa targetCount/unit khi ở mode check
    if (body.targetCount !== undefined || body.unit !== undefined) {
      return res.status(400).json({
        success: false,
        message: 'Không thể cập nhật số lần mục tiêu hoặc đơn vị cho chế độ đánh dấu',
        hint: 'Thói quen này sử dụng chế độ đánh dấu đơn giản. Số lần mục tiêu và đơn vị không áp dụng.'
      });
    }
    // Đảm bảo giá trị mặc định
    updates.targetCount = 1;
    updates.unit = '';

  } else if (trackingMode === 'count') {
    //  Cho phép sửa targetCount/unit khi ở mode count
    
    // Nếu có cố gắng sửa targetCount
    if (body.targetCount !== undefined) {
      const tc = Number(body.targetCount);
      if (isNaN(tc) || tc <= 0) {
        return res.status(400).json({
          success: false,
          message: 'Số lần mục tiêu phải là số dương cho chế độ đếm số lần'
        });
      }
      updates.targetCount = tc;
    }

    // Nếu có cố gắng sửa unit
    if (body.unit !== undefined) {
      const allowedUnits = ['times', 'reps', 'pages', 'ml', 'km', 'minute', 'phút', 'lần', 'trang', 'ly', 'custom', ''];
      const unitValue = String(body.unit).trim();
      
      updates.unit = unitValue;
      
      // Nếu muốn kiểm tra strict, bỏ comment dòng dưới:
      // if (unitValue !== '' && !allowedUnits.includes(unitValue)) {
      //   return res.status(400).json({ 
      //     success: false, 
      //     message: `Đơn vị phải là một trong: ${allowedUnits.join(', ')}` 
      //   });
      // }
    }
  }

  // Apply update
  const updatedHabit = await Habit.findByIdAndUpdate(
    habitId,
    updates,
    { new: true, runValidators: true }
  );

  res.json({
    success: true,
    message: 'Cập nhật thói quen thành công',
    habit: updatedHabit
  });
});

//     Delete habit 
const deleteHabit = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;

  const habit = await Habit.findOne({ _id: habitId, userId });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }
  await Habit.findByIdAndDelete(habitId, { isActive: false });

  res.json({
    success: true,
    message: 'Habit deleted successfully'
  });
});

// ==================== Tracking Operations ====================

// @desc    Track habit completion
// @route   POST /api/habits/:habitId/track
// @access  Private
const trackHabit = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const { status, notes, date, mood } = req.body;

  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  if (habit.trackingMode === 'count') {
    return res.status(400).json({
      success: false,
      message: 'This habit uses count tracking mode. Please use /sub-tracking endpoint instead.',
      hint: `POST /api/habits/${habitId}/sub-tracking`
    });
  }

  const allowedStatuses = ['completed', 'skipped', 'failed'];
  if (!allowedStatuses.includes(status)) {
    return res.status(400).json({
      success: false,
      message: `Invalid status. Must be one of: ${allowedStatuses.join(', ')}`
    });
  }

  let trackingDate;
  if (date) {
    const parts = date.split('-');
    trackingDate = new Date(Date.UTC(
      parseInt(parts[0]),
      parseInt(parts[1]) - 1,
      parseInt(parts[2]),
      0, 0, 0, 0
    ));
  } else {
    const now = new Date();
    trackingDate = new Date(Date.UTC(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      0, 0, 0, 0
    ));
  }

  const today = new Date();
  const todayUTC = new Date(Date.UTC(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
    0, 0, 0, 0
  ));

  if (trackingDate > todayUTC) {
    return res.status(400).json({
      success: false,
      message: 'Cannot track future dates'
    });
  }

  const daysDiff = Math.floor((todayUTC - trackingDate) / (1000 * 60 * 60 * 24));
  if (daysDiff > 0) {
    return res.status(400).json({
      success: false,
      message: 'Cannot track habits in the past '
    });
  }

  try {
    const existingTracking = await HabitTracking.findOne({
      userId,
      habitId,
      date: trackingDate
    });

    let isFirstTracking = false;
    let previousStatus = null;

    if (existingTracking) {
      previousStatus = existingTracking.status;

      if (existingTracking.status === status) {
        existingTracking.notes = notes || existingTracking.notes;
        existingTracking.mood = mood || existingTracking.mood;
        await existingTracking.save();

        return res.json({
          success: true,
          message: 'Notes and mood updated',
          tracking: existingTracking
        });
      }

      existingTracking.status = status;
      existingTracking.notes = notes || existingTracking.notes;
      existingTracking.mood = mood || existingTracking.mood;
      existingTracking.completedAt = status === 'completed' ? new Date() : null;
      existingTracking.completedCount = status === 'completed' ? 1 : 0;
      await existingTracking.save();

      await updateHabitStats(habitId, userId, false);

      return res.json({
        success: true,
        message: `Status updated from "${previousStatus}" to "${status}"`,
        tracking: existingTracking,
        info: 'Stats updated but no new achievements (already tracked this date)'
      });

    } else {
      isFirstTracking = true;
    }

    const tracking = await HabitTracking.create({
      userId,
      habitId,
      date: trackingDate,
      status,
      completedAt: status === 'completed' ? new Date() : null,
      completedCount: status === 'completed' ? 1 : 0,
      targetCount: 1,
      notes: notes || '',
      mood: mood || null
    });

    const newAchievements = await updateHabitStats(habitId, userId, true);

    res.json({
      success: true,
      message: `Habit ${status} successfully`,
      tracking,

      ...(newAchievements && newAchievements.length > 0 && {
        newAchievements: newAchievements.map(ach => ({
          id: ach.achievementId,
          title: ach.title,
          description: ach.description,
          icon: ach.icon,
          rarity: ach.rarity,
          rewards: ach.rewards
        }))
      })
    });

  } catch (error) {
    if (error.code === 11000) {
      const existingTracking = await HabitTracking.findOne({
        userId,
        habitId,
        date: trackingDate
      });

      if (existingTracking) {
        existingTracking.notes = notes || existingTracking.notes;
        existingTracking.mood = mood || existingTracking.mood;
        await existingTracking.save();

        return res.json({
          success: true,
          message: 'Tracking already exists, notes updated',
          tracking: existingTracking
        });
      }
    }

    res.status(500).json({
      success: false,
      message: 'Error tracking habit',
      error: error.message
    });
  }
});




const getHabitTrackings = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const { date, from, to, status, limit = 30, page = 1 } = req.query;

  // Verify habit exists
  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // Build query
  let query = { userId, habitId };

  // Filter by specific date
  if (date) {
    const filterDate = new Date(date + 'T00:00:00.000Z');
    query.date = filterDate;
  }
  // Filter by date range
  else if (from || to) {
    query.date = {};
    if (from) {
      const fromDate = new Date(from + 'T00:00:00.000Z');
      query.date.$gte = fromDate;
    }
    if (to) {
      const toDate = new Date(to + 'T23:59:59.999Z');
      query.date.$lte = toDate;
    }
  }

  // Filter by status
  if (status) {
    query.status = status;
  }

  // Pagination
  const skip = (parseInt(page) - 1) * parseInt(limit);

  // Get tracking records
  const trackings = await HabitTracking.find(query)
    .sort({ date: -1 })
    .limit(parseInt(limit))
    .skip(skip)
    .lean();

  const total = await HabitTracking.countDocuments(query);

  // Format response based on tracking mode
  const formatted = trackings.map(t => {
    const base = {
      id: t._id,
      date: new Date(t.date).toISOString().split('T')[0],
      status: t.status,
      notes: t.notes || '',
      mood: t.mood || null,
      completedAt: t.completedAt,
      createdAt: t.createdAt
    };

    // Add count information for COUNT mode
    if (habit.trackingMode === 'count') {
      base.completedCount = t.completedCount;
      base.targetCount = t.targetCount;
      base.progress = `${t.completedCount}/${t.targetCount}`;
      base.progressPercentage = Math.round((t.completedCount / t.targetCount) * 100);
    }

    return base;
  });

  // Calculate statistics
  const stats = {
    total: total,
    completed: trackings.filter(t => t.status === 'completed').length,
    inProgress: trackings.filter(t => t.status === 'in-progress').length,
    skipped: trackings.filter(t => t.status === 'skipped').length,
    failed: trackings.filter(t => t.status === 'failed').length,
    pending: trackings.filter(t => t.status === 'pending').length
  };

  // Add completion rate
  if (stats.total > 0) {
    stats.completionRate = Math.round((stats.completed / stats.total) * 100);
  }

  // NEW: Get sub-trackings if date is specified and COUNT mode
  let subTrackings = undefined;
  if (date && habit.trackingMode === 'count' && trackings.length > 0) {
    const filterDate = new Date(date + 'T00:00:00.000Z');
    const nextDay = new Date(date + 'T00:00:00.000Z');
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);

    const subs = await HabitSubTracking.find({
      habitId,
      userId,
      startTime: {
        $gte: filterDate,
        $lt: nextDay
      }
    })
    .sort({ startTime: -1 })
    .lean();

    if (subs.length > 0) {
      subTrackings = subs.map(sub => {
        const duration = sub.endTime
          ? Math.round((new Date(sub.endTime) - new Date(sub.startTime)) / 60000)
          : null;

        return {
          id: sub._id,
          time: new Date(sub.startTime).toTimeString().slice(0, 5),
          endTime: sub.endTime ? new Date(sub.endTime).toTimeString().slice(0, 5) : null,
          duration: duration ? `${duration} phút` : null,
          quantity: sub.quantity,
          note: sub.note || ''
        };
      });
    }
  }

  res.json({
    success: true,
    habit: {
      id: habit._id,
      name: habit.name,
      trackingMode: habit.trackingMode,
      unit: habit.unit || 'lần',
      targetCount: habit.targetCount
    },
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / parseInt(limit)),
      hasNextPage: parseInt(page) < Math.ceil(total / parseInt(limit)),
      hasPrevPage: parseInt(page) > 1
    },
    stats,
    filters: {
      date: date || null,
      from: from || null,
      to: to || null,
      status: status || null
    },
    trackings: formatted,
    ...(subTrackings && { subTrackings }) // Only include if exists
  });
});

const updateHabitTracking = asyncHandler(async (req, res) => {
  const { habitId, trackingId } = req.params;
  const userId = req.user.id;
  const { status, notes, mood, completedAt } = req.body;

  // 1. Verify habit exists and is CHECK mode
  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // CHỈ CHO CHECK MODE
  if (habit.trackingMode === 'count') {
    return res.status(400).json({
      success: false,
      message: 'This endpoint is for check mode only. Use sub-tracking endpoints for count mode.'
    });
  }

  // 2. Find tracking record
  const tracking = await HabitTracking.findOne({
    _id: trackingId,
    habitId,
    userId
  });

  if (!tracking) {
    return res.status(404).json({
      success: false,
      message: 'Tracking record not found'
    });
  }

  // 3. Validate status
  const allowedStatuses = ['completed', 'skipped', 'failed'];
  if (status && !allowedStatuses.includes(status)) {
    return res.status(400).json({
      success: false,
      message: `Invalid status. Must be one of: ${allowedStatuses.join(', ')}`
    });
  }

  // 4. Update fields
  if (status !== undefined) {
    tracking.status = status;

    // Nếu chuyển sang completed → set completedAt và completedCount
    if (status === 'completed') {
      tracking.completedCount = 1;
      tracking.completedAt = completedAt ? new Date(completedAt) : new Date();
    }
    // Nếu chuyển sang skipped/failed → xóa completedAt và reset count
    else {
      tracking.completedCount = 0;
      tracking.completedAt = null;
    }
  }

  // 5. Update completedAt nếu có (và status là completed)
  if (completedAt && tracking.status === 'completed') {
    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (!timeRegex.test(completedAt)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid time format. Use HH:mm (e.g., 14:30)'
      });
    }

    const [hours, minutes] = completedAt.split(':').map(Number);
    const completedDate = new Date(tracking.date);
    completedDate.setHours(hours, minutes, 0, 0);

    // Validate không set thời gian tương lai
    if (completedDate > new Date()) {
      return res.status(400).json({
        success: false,
        message: 'Cannot set future time'
      });
    }

    tracking.completedAt = completedDate;
  }

  // 6. Update notes
  if (notes !== undefined) {
    tracking.notes = notes;
  }

  // 7. Update mood
  if (mood !== undefined) {
    tracking.mood = mood;
  }

  // 8. Save
  await tracking.save();
  await updateHabitStats(habitId, userId);

  // 9. Format response
  res.json({
    success: true,
    message: 'Tracking updated successfully',
    tracking: {
      id: tracking._id,
      date: tracking.date.toISOString().split('T')[0],
      status: tracking.status,
      completedAt: tracking.completedAt
        ? tracking.completedAt.toTimeString().slice(0, 5)
        : null,
      notes: tracking.notes,
      mood: tracking.mood,
      updatedAt: tracking.updatedAt
    }
  });
});


// ============================================
// XÓA TRACKING - CHECK MODE
// ============================================
const deleteHabitTracking = asyncHandler(async (req, res) => {
  const { habitId, trackingId } = req.params;
  const userId = req.user.id;

  // 1. Verify habit exists and is CHECK mode
  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // CHỈ CHO CHECK MODE
  if (habit.trackingMode === 'count') {
    return res.status(400).json({
      success: false,
      message: 'This endpoint is for check mode only. Use sub-tracking endpoints for count mode.'
    });
  }

  // 2. Find and delete tracking
  const tracking = await HabitTracking.findOne({
    _id: trackingId,
    habitId,
    userId
  });

  if (!tracking) {
    return res.status(404).json({
      success: false,
      message: 'Tracking record not found'
    });
  }

  // Lưu thông tin trước khi xóa (để log)
  const deletedInfo = {
    date: tracking.date.toISOString().split('T')[0],
    status: tracking.status,
    notes: tracking.notes,
    mood: tracking.mood
  };

  // 3. Delete the tracking
  await HabitTracking.findByIdAndDelete(trackingId);

  // 4. Update habit stats
  await updateHabitStats(habitId, userId);

  // 5. Response
  res.json({
    success: true,
    message: 'Tracking deleted successfully',
    deleted: deletedInfo
  });
});


// ============================================
// XÓA CẢ NGÀY - COUNT MODE (Bonus)
// ============================================
const deleteHabitTrackingDay = asyncHandler(async (req, res) => {
  const { habitId, date } = req.params; // date format: YYYY-MM-DD
  const userId = req.user.id;

  // 1. Verify habit exists and is COUNT mode
  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // CHỈ CHO COUNT MODE
  if (habit.trackingMode === 'check') {
    return res.status(400).json({
      success: false,
      message: 'This endpoint is for count mode only.'
    });
  }

  // 2. Parse date
  const trackingDate = new Date(date);
  trackingDate.setHours(0, 0, 0, 0);

  const nextDay = new Date(trackingDate);
  nextDay.setDate(nextDay.getDate() + 1);

  // 3. Find parent tracking
  const habitTracking = await HabitTracking.findOne({
    habitId,
    userId,
    date: trackingDate
  });

  if (!habitTracking) {
    return res.status(404).json({
      success: false,
      message: 'No tracking found for this date'
    });
  }

  // 4. Count sub-trackings trước khi xóa
  const subCount = await HabitSubTracking.countDocuments({
    habitId,
    userId,
    startTime: {
      $gte: trackingDate,
      $lt: nextDay
    }
  });

  // 5. Delete all sub-trackings of this day
  await HabitSubTracking.deleteMany({
    habitId,
    userId,
    startTime: {
      $gte: trackingDate,
      $lt: nextDay
    }
  });

  // 6. Delete parent tracking
  await HabitTracking.findByIdAndDelete(habitTracking._id);

  // 7. Update stats
  await updateHabitStats(habitId, userId);

  // 8. Response
  res.json({
    success: true,
    message: 'Tracking day deleted successfully',
    deleted: {
      date: date,
      subTrackingsDeleted: subCount,
      totalQuantity: habitTracking.completedCount
    }
  });
});



const getHabitSubTrackings = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const { date, from, to, limit = 50, page = 1 } = req.query;

  // Verify habit exists
  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // Build query
  let query = { habitId, userId };

  // Filter by specific date
  if (date) {
    const filterDate = new Date(date + 'T00:00:00.000Z');
    const nextDay = new Date(date + 'T00:00:00.000Z');
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);

    query.startTime = {
      $gte: filterDate,
      $lt: nextDay
    };
  }
  // Filter by date range
  else if (from || to) {
    query.startTime = {};
    if (from) {
      const fromDate = new Date(from + 'T00:00:00.000Z');
      query.startTime.$gte = fromDate;
    }
    if (to) {
      const toDate = new Date(to + 'T23:59:59.999Z');
      query.startTime.$lte = toDate;
    }
  }

  // Pagination
  const skip = (parseInt(page) - 1) * parseInt(limit);

  // Get sub-trackings
  const subTrackings = await HabitSubTracking.find(query)
    .sort({ startTime: -1 })
    .limit(parseInt(limit))
    .skip(skip)
    .lean();

  const total = await HabitSubTracking.countDocuments(query);

  // Format response
  const formatted = subTrackings.map(sub => {
    const duration = sub.endTime
      ? Math.round((new Date(sub.endTime) - new Date(sub.startTime)) / 60000)
      : null;

    return {
      id: sub._id,
      date: new Date(sub.startTime).toISOString().split('T')[0],
      time: new Date(sub.startTime).toISOString().slice(11, 16), // ✅ Sửa: dùng toISOString() như tracking
      endTime: sub.endTime ? new Date(sub.endTime).toISOString().slice(11, 16) : null, // ✅ Sửa
      duration: duration ? `${duration} phút` : null,
      quantity: sub.quantity,
      note: sub.note || '',
      createdAt: sub.createdAt
    };
  });

  // Calculate summary
  const totalQuantity = subTrackings.reduce((sum, sub) => sum + sub.quantity, 0);
  const totalDuration = subTrackings
    .filter(sub => sub.endTime)
    .reduce((sum, sub) => {
      return sum + (new Date(sub.endTime) - new Date(sub.startTime)) / 60000;
    }, 0);

  // ✨ NEW: Get parent tracking info if date is specified
  let trackingInfo = undefined;
  if (date) {
    const filterDate = new Date(date + 'T00:00:00.000Z');

    const parentTracking = await HabitTracking.findOne({
      habitId,
      userId,
      date: filterDate
    }).lean();

    if (parentTracking) {
      trackingInfo = {
        id: parentTracking._id,
        date: new Date(parentTracking.date).toISOString().split('T')[0],
        status: parentTracking.status,
        completedCount: parentTracking.completedCount,
        targetCount: parentTracking.targetCount,
        progress: `${parentTracking.completedCount}/${parentTracking.targetCount}`,
        progressPercentage: Math.round((parentTracking.completedCount / parentTracking.targetCount) * 100)
      };
    }
  }

  res.json({
    success: true,
    habit: {
      id: habit._id,
      name: habit.name,
      unit: habit.unit || 'lần',
      targetCount: habit.targetCount
    },
    ...(trackingInfo && { tracking: trackingInfo }),
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / parseInt(limit))
    },
    summary: {
      totalEntries: total,
      totalQuantity,
      totalDuration: totalDuration > 0 ? `${Math.round(totalDuration)} phút` : null,
      averagePerEntry: total > 0 ? Math.round(totalQuantity / total * 10) / 10 : 0
    },
    subTrackings: formatted
  });
});

const addHabitSubTracking = async (req, res) => {
  try {
    const { habitId } = req.params;
    const userId = req.user.id;
    const {
      quantity = 1,
      date,
      startTime,
      endTime,
      note,
      mood
    } = req.body;

    const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
    if (!habit) {
      return res.status(404).json({ success: false, message: 'Habit not found' });
    }

    if (habit.trackingMode === 'check') {
      return res.status(400).json({
        success: false,
        message: 'This habit uses check tracking mode. Please use /track endpoint instead.',
        hint: `POST /api/habits/${habitId}/track`
      });
    }

    if (!startTime) {
      return res.status(400).json({
        success: false,
        message: 'startTime is required (format: HH:mm, e.g., 08:30)'
      });
    }

    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (!timeRegex.test(startTime)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid startTime format. Use HH:mm (e.g., 08:30)'
      });
    }

    if (quantity < 1) {
      return res.status(400).json({
        success: false,
        message: 'Quantity must be at least 1'
      });
    }

    // Parse date
    let trackingDate;
    if (date) {
      const parts = date.split('-');
      trackingDate = new Date(Date.UTC(
        parseInt(parts[0]),
        parseInt(parts[1]) - 1,
        parseInt(parts[2]),
        0, 0, 0, 0
      ));
    } else {
      const now = new Date();
      trackingDate = new Date(Date.UTC(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        0, 0, 0, 0
      ));
    }

    // Validate date
    if (date) {
      const today = new Date();
      const todayUTC = new Date(Date.UTC(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
        0, 0, 0, 0
      ));

      const daysDiff = Math.floor((todayUTC - trackingDate) / (1000 * 60 * 60 * 24));

      if (daysDiff > 0) {
        return res.status(400).json({
          success: false,
          message: 'Cannot track habits in the past'
        });
      }

      if (trackingDate > todayUTC) {
        return res.status(400).json({
          success: false,
          message: 'Cannot track future dates'
        });
      }
    }

    // Parse startTime
    const [startH, startM] = startTime.split(':').map(Number);
    const localStartTime = new Date(trackingDate);
    localStartTime.setUTCHours(startH, startM, 0, 0);
    
    const localYear = localStartTime.getUTCFullYear();
    const localMonth = localStartTime.getUTCMonth();
    const localDay = localStartTime.getUTCDate();
    const actualStartTime = new Date(localYear, localMonth, localDay, startH, startM, 0, 0);

    const now = new Date();

    if (actualStartTime > now) {
      return res.status(400).json({
        success: false,
        message: 'Cannot track future time',
        debug: {
          yourInput: startTime,
          parsedTime: actualStartTime.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
          currentTime: now.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
        }
      });
    }

    // Kiểm tra lần tracking trước đó
    const lastSubTracking = await HabitSubTracking.findOne({
      habitId,
      userId,
      startTime: { 
        $gte: trackingDate,
        $lt: new Date(trackingDate.getTime() + 24 * 60 * 60 * 1000)
      }
    }).sort({ startTime: -1 });

    if (lastSubTracking) {
      const lastEndTime = lastSubTracking.endTime || lastSubTracking.startTime;
      
      if (actualStartTime <= lastEndTime) {
        return res.status(400).json({
          success: false,
          message: 'Start time must be after the previous tracking session',
          previousTracking: {
            startTime: lastSubTracking.startTime.toLocaleString('vi-VN', { 
              hour: '2-digit', 
              minute: '2-digit',
              timeZone: 'Asia/Ho_Chi_Minh'
            }),
            endTime: lastSubTracking.endTime 
              ? lastSubTracking.endTime.toLocaleString('vi-VN', { 
                  hour: '2-digit', 
                  minute: '2-digit',
                  timeZone: 'Asia/Ho_Chi_Minh'
                })
              : null,
            suggestion: `Your new start time must be after ${lastEndTime.toLocaleString('vi-VN', { 
              hour: '2-digit', 
              minute: '2-digit',
              timeZone: 'Asia/Ho_Chi_Minh'
            })}`
          }
        });
      }
    }

    // Parse endTime
    let actualEndTime = null;
    if (endTime) {
      if (!timeRegex.test(endTime)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid endTime format. Use HH:mm (e.g., 09:30)'
        });
      }

      const [endH, endM] = endTime.split(':').map(Number);
      const localEndTimeBase = new Date(trackingDate);
      localEndTimeBase.setUTCHours(endH, endM, 0, 0);
      
      const endYear = localEndTimeBase.getUTCFullYear();
      const endMonth = localEndTimeBase.getUTCMonth();
      const endDay = localEndTimeBase.getUTCDate();
      actualEndTime = new Date(endYear, endMonth, endDay, endH, endM, 0, 0);

      if (actualEndTime <= actualStartTime) {
        return res.status(400).json({
          success: false,
          message: 'End time must be after start time'
        });
      }

      const durationMinutes = (actualEndTime - actualStartTime) / (1000 * 60);
      const validationRules = getValidationRules(habit, quantity, durationMinutes);

      if (!validationRules.isValid) {
        return res.status(400).json({
          success: false,
          message: validationRules.message,
          details: {
            quantity,
            duration: `${Math.floor(durationMinutes)} phút`,
            unit: habit.unit || 'lần',
            suggestion: validationRules.suggestion
          }
        });
      }
    }

    let habitTracking = await HabitTracking.findOne({
      habitId,
      userId,
      date: trackingDate
    });

    const isFirstTrackingOfDay = !habitTracking;
    const wasCompleted = habitTracking?.status === 'completed';

    if (!habitTracking) {
      habitTracking = await HabitTracking.create({
        habitId,
        userId,
        date: trackingDate,
        targetCount: habit.targetCount || 1,
        completedCount: 0,
        status: 'pending'
      });
    }

    if (habitTracking.status === 'completed' && !req.body.override) {
      return res.status(400).json({
        success: false,
        message: 'This habit is already completed for this date',
        currentProgress: `${habitTracking.completedCount}/${habitTracking.targetCount}`,
        hint: 'Add "override": true to force add more'
      });
    }

    const sub = await HabitSubTracking.create({
      habitTrackingId: habitTracking._id,
      habitId,
      userId,
      startTime: actualStartTime,
      endTime: actualEndTime,
      quantity,
      note,
      mood
    });

    const newCompletedCount = Math.min(
      habitTracking.completedCount + quantity,
      habitTracking.targetCount
    );

    const previousStatus = habitTracking.status;
    habitTracking.completedCount = newCompletedCount;

    if (habitTracking.completedCount >= habitTracking.targetCount) {
      habitTracking.status = 'completed';
      if (!wasCompleted) {
        habitTracking.completedAt = new Date();
      }
    } else {
      habitTracking.status = 'in-progress';
    }

    await habitTracking.save();

    let shouldCheckAchievements = false;

    if (isFirstTrackingOfDay) {
      shouldCheckAchievements = true;
    } else if (previousStatus !== 'completed' && habitTracking.status === 'completed') {
      shouldCheckAchievements = true;
    }

    await updateHabitStats(habitId, userId, shouldCheckAchievements);

    let newAchievements = [];
    if (shouldCheckAchievements) {

    }

    const unitLabel = habit.unit ? habit.unit : 'lần';
    const progress = `${habitTracking.completedCount}/${habitTracking.targetCount}`;

    const today = new Date();
    const todayUTC = new Date(Date.UTC(
      today.getFullYear(),
      today.getMonth(),
      today.getDate(),
      0, 0, 0, 0
    ));
    const isToday = trackingDate.getTime() === todayUTC.getTime();

    const duration = actualEndTime
      ? Math.round((actualEndTime - actualStartTime) / 60000)
      : null;

    res.status(201).json({
      success: true,
      message: `Đã ghi nhận ${quantity} ${unitLabel}${!isToday ? ' cho ngày ' + trackingDate.toISOString().split('T')[0] : ''}`,
      tracking: {
        date: trackingDate.toISOString().split('T')[0],
        startTime: actualStartTime.toLocaleTimeString('vi-VN', { 
          hour: '2-digit', 
          minute: '2-digit',
          hour12: false 
        }),
        endTime: actualEndTime 
          ? actualEndTime.toLocaleTimeString('vi-VN', { 
              hour: '2-digit', 
              minute: '2-digit',
              hour12: false 
            })
          : null,
        duration: duration ? `${duration} phút` : null,
        isToday,
        progress,
        status: habitTracking.status,
        isCompleted: habitTracking.status === 'completed',
        isFirstTrackingOfDay,
        achievementsChecked: shouldCheckAchievements
      },
      subTracking: sub,

      ...(newAchievements.length > 0 && {
        newAchievements: newAchievements.map(ach => ({
          id: ach.achievementId,
          title: ach.title,
          description: ach.description,
          icon: ach.icon,
          rarity: ach.rarity,
          rewards: ach.rewards
        }))
      })
    });

  } catch (err) {
    console.error('Sub tracking error:', err);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: err.message
    });
  }
};

const updateHabitSubTracking = asyncHandler(async (req, res) => {
  const { habitId, subId } = req.params;
  const userId = req.user.id;
  const { quantity, startTime, time, endTime, note, mood } = req.body;

  const actualStartTime = startTime || time;

  //  Helper function format date local
  const formatLocalDate = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  // Verify habit
  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // Find sub-tracking
  const subTracking = await HabitSubTracking.findOne({
    _id: subId,
    habitId,
    userId
  });

  if (!subTracking) {
    return res.status(404).json({
      success: false,
      message: 'Sub-tracking entry not found'
    });
  }

  //  FIX: Get the tracking date với UTC
  const startTimeDate = new Date(subTracking.startTime);
  const trackingDate = new Date(Date.UTC(
    startTimeDate.getUTCFullYear(),
    startTimeDate.getUTCMonth(),
    startTimeDate.getUTCDate(),
    0, 0, 0, 0
  ));

  // Get parent tracking record
  const habitTracking = await HabitTracking.findOne({
    habitId,
    userId,
    date: trackingDate
  });

  if (!habitTracking) {
    return res.status(404).json({
      success: false,
      message: 'Parent tracking record not found'
    });
  }

  // Store old quantity for recalculation
  const oldQuantity = subTracking.quantity;
  let quantityChanged = false;

  // Validate time format regex
  const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;

  // Update quantity
  if (quantity !== undefined && quantity > 0) {
    if (quantity !== oldQuantity) {
      subTracking.quantity = quantity;
      quantityChanged = true;
    }
  }

  // Update startTime (support both 'time' and 'startTime')
  if (actualStartTime !== undefined) {
    if (!timeRegex.test(actualStartTime)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid startTime format. Use HH:mm (e.g., 08:30)'
      });
    }
    const [hours, minutes] = actualStartTime.split(':').map(Number);
    
    // FIX: Dùng UTC time
    const newStartTime = new Date(trackingDate);
    newStartTime.setUTCHours(hours, minutes, 0, 0);

    // Validate không track tương lai
    if (newStartTime > new Date()) {
      return res.status(400).json({
        success: false,
        message: 'Cannot set future time'
      });
    }

    subTracking.startTime = newStartTime;
  }

  // Update endTime
  if (endTime !== undefined) {
    if (endTime === null || endTime === '') {
      subTracking.endTime = null;
    } else {
      if (!timeRegex.test(endTime)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid endTime format. Use HH:mm (e.g., 09:30)'
        });
      }

      const [hours, minutes] = endTime.split(':').map(Number);
      
      //  FIX: Dùng UTC time
      const newEndTime = new Date(trackingDate);
      newEndTime.setUTCHours(hours, minutes, 0, 0);

      // Validate endTime phải sau startTime
      if (newEndTime <= subTracking.startTime) {
        return res.status(400).json({
          success: false,
          message: 'End time must be after start time'
        });
      }

      subTracking.endTime = newEndTime;
    }
  }

  //  VALIDATE RULES nếu có endTime + quantity
  if (subTracking.endTime && (quantity !== undefined || endTime !== undefined)) {
    const durationMinutes = (subTracking.endTime - subTracking.startTime) / (1000 * 60);
    const finalQuantity = quantity !== undefined ? quantity : subTracking.quantity;
    const validationRules = getValidationRules(habit, finalQuantity, durationMinutes);

    if (!validationRules.isValid) {
      return res.status(400).json({
        success: false,
        message: validationRules.message,
        details: {
          quantity: finalQuantity,
          duration: `${Math.floor(durationMinutes)} phút`,
          unit: habit.unit || 'lần',
          suggestion: validationRules.suggestion
        }
      });
    }
  }

  // Update note
  if (note !== undefined) {
    subTracking.note = note;
  }

  // Update mood
  if (mood !== undefined) {
    subTracking.mood = mood;
  }

  await subTracking.save();

  // Recalculate parent tracking if quantity changed
  if (quantityChanged) {
    const quantityDiff = subTracking.quantity - oldQuantity;
    const newCompletedCount = Math.max(0, habitTracking.completedCount + quantityDiff);
    habitTracking.completedCount = Math.min(newCompletedCount, habitTracking.targetCount);

    if (habitTracking.completedCount >= habitTracking.targetCount) {
      habitTracking.status = 'completed';
      if (!habitTracking.completedAt) {
        habitTracking.completedAt = new Date();
      }
    } else if (habitTracking.completedCount === 0) {
      habitTracking.status = 'pending';
      habitTracking.completedAt = null;
    } else {
      habitTracking.status = 'in-progress';
      habitTracking.completedAt = null;
    }

    await habitTracking.save();
    await updateHabitStats(habitId, userId);
  }

  // Calculate duration
  const duration = subTracking.endTime
    ? Math.round((subTracking.endTime - subTracking.startTime) / 60000)
    : null;

  //  FIX: Format response với UTC time
  res.json({
    success: true,
    message: 'Sub-tracking updated successfully',
    subTracking: {
      id: subTracking._id,
      date: new Date(trackingDate).toISOString().split('T')[0],
      startTime: new Date(subTracking.startTime).toISOString().slice(11, 16),
      endTime: subTracking.endTime ? new Date(subTracking.endTime).toISOString().slice(11, 16) : null,
      duration: duration ? `${duration} phút` : null,
      quantity: subTracking.quantity,
      note: subTracking.note,
      mood: subTracking.mood
    },
    tracking: {
      progress: `${habitTracking.completedCount}/${habitTracking.targetCount}`,
      status: habitTracking.status
    }
  });
});

const deleteHabitSubTracking = asyncHandler(async (req, res) => {
  const { habitId, subId } = req.params;
  const userId = req.user.id;

  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  const subTracking = await HabitSubTracking.findOne({
    _id: subId,
    habitId,
    userId
  });

  if (!subTracking) {
    return res.status(404).json({
      success: false,
      message: 'Sub-tracking entry not found'
    });
  }

  const quantity = subTracking.quantity;
  
  //  FIX: Dùng Date.UTC() giống như addHabitSubTracking
  const startTime = new Date(subTracking.startTime);
  const trackingDate = new Date(Date.UTC(
    startTime.getUTCFullYear(),
    startTime.getUTCMonth(),
    startTime.getUTCDate(),
    0, 0, 0, 0
  ));

  // Delete the sub-tracking
  await HabitSubTracking.findByIdAndDelete(subId);

  // Update parent tracking
  const habitTracking = await HabitTracking.findOne({
    habitId,
    userId,
    date: trackingDate
  });

  if (habitTracking) {
    habitTracking.completedCount = Math.max(0, habitTracking.completedCount - quantity);

    // Update status
    if (habitTracking.completedCount === 0) {
      habitTracking.status = 'pending';
      habitTracking.completedAt = null;
    } else if (habitTracking.completedCount < habitTracking.targetCount) {
      habitTracking.status = 'in-progress';
      habitTracking.completedAt = null;
    }

    await habitTracking.save();
    await updateHabitStats(habitId, userId);
  } else {
    // 🔧 Debug: Log nếu không tìm thấy
    console.error(`[DELETE] HabitTracking not found:`, {
      habitId,
      userId,
      trackingDate: trackingDate.toISOString(),
      subTrackingStartTime: subTracking.startTime
    });
  }

  res.json({
    success: true,
    message: 'Sub-tracking entry deleted successfully',
    tracking: habitTracking ? {
      progress: `${habitTracking.completedCount}/${habitTracking.targetCount}`,
      status: habitTracking.status
    } : null
  });
});

//  HELPER FUNCTION: Validation Rules dựa trên loại habit


function getValidationRules(habit, quantity, durationMinutes) {
  const unit = habit.unit?.toLowerCase()?.trim() || '';

  //  Rule chuẩn - chỉ kiểm tra MIN (quá nhanh), bỏ MAX (cho phép làm chậm)
  const rules = {
    /* === CHẠY BỘ / THỂ THAO === */
    km: { min: 5, name: 'km', message: 'Chạy bộ' },
    m: { min: 0.1, name: 'mét', message: 'Chạy nước rút' },
    bước: { min: 0.01, name: 'bước', message: 'Đi bộ' },

    /* === UỐNG NƯỚC / SỮA === */
    ly: { min: 0.5, name: 'ly', message: 'Uống nước/sữa' },
    cốc: { min: 0.5, name: 'cốc', message: 'Uống nước/sữa' },
    lít: { min: 1.5, name: 'lít', message: 'Uống nước' },
    ml: { min: 0.1, name: 'ml', message: 'Uống nước' },

    /* === ĐỌC SÁCH === */
    trang: { min: 2, name: 'trang', message: 'Đọc sách' },
    page: { min: 2, name: 'trang', message: 'Đọc sách' },
    cuốn: { min: 30, name: 'cuốn', message: 'Đọc sách' },
    chương: { min: 5, name: 'chương', message: 'Đọc sách' },

    /* === TẬP GYM === */
    lần: { min: 10, name: 'lần', message: 'Tập luyện' },
    rep: { min: 10, name: 'rep', message: 'Tập luyện' },
    cái: { min: 10, name: 'cái', message: 'Tập luyện' },
    set: { min: 2, name: 'hiệp', message: 'Tập luyện' },
    kg: { min: 1, name: 'kg', message: 'Nâng tạ' },

    /* === THIỀN / YOGA === */
    phút: { min: 5, tolerance: 0.15, type: 'exact', name: 'phút', message: 'Thiền / Yoga' },
    minute: { min: 5, tolerance: 0.15, type: 'exact', name: 'minute', message: 'Meditation / Yoga' },
    giờ: { min: 0.1, tolerance: 0.15, type: 'exact', name: 'giờ', message: 'Thiền / Yoga', multiplier: 60 },
    hour: { min: 0.1, tolerance: 0.15, type: 'exact', name: 'hour', message: 'Meditation / Yoga', multiplier: 60 },

    /* === HỌC TẬP === */
    bài: { min: 3, name: 'bài', message: 'Làm bài tập' },
    'video': { min: 5, name: 'video', message: 'Xem video học' },
    từ: { min: 1, name: 'từ vựng', message: 'Học từ vựng' },
    'khóa học': { min: 30, name: 'khóa học', message: 'Tham gia khóa học' },
    'kỹ năng': { min: 60, name: 'kỹ năng', message: 'Học kỹ năng mới' },

    /* === TÀI CHÍNH === */
    k: { min: 1, name: 'nghìn đồng', message: 'Tiết kiệm tiền' },
    đ: { min: 1000, name: 'đồng', message: 'Tiết kiệm tiền' },
    vnd: { min: 1000, name: 'VND', message: 'Tiết kiệm tiền' },
    '%': { min: 2, name: '%', message: 'Tiết kiệm/Đầu tư' },

    /* === NGỦ === */
    'giờ-ngủ': { min: 4, tolerance: 0.1, type: 'exact', name: 'giờ', message: 'Ngủ' },

    /* === ĂN UỐNG / DINH DƯỠNG === */
    'bữa': { min: 10, name: 'bữa', message: 'Ăn uống' },
    'calo': { min: 0.1, name: 'calo', message: 'Ghi nhận dinh dưỡng' },
    'phần': { min: 1, name: 'phần', message: 'Ăn trái cây/rau' },

    /* === CÔNG VIỆC / SÁNG TẠO === */
    'task': { min: 5, name: 'task', message: 'Hoàn thành công việc' },
    'dòng': { min: 0.5, name: 'dòng code', message: 'Viết code' },
    'dự án': { min: 30, name: 'dự án', message: 'Làm dự án' },

    /* === VIẾT LÁC === */
    'nhật ký': { min: 5, tolerance: 0.2, type: 'exact', name: 'phút viết', message: 'Viết nhật ký' },

    /* === XÃ HỘI / GIAO TIẾP === */
    'cuộc gọi': { min: 3, name: 'cuộc gọi', message: 'Gọi điện cho người thân' },
    'người': { min: 5, name: 'người', message: 'Gặp gỡ/Giao tiếp' },

    /* === MINDFULNESS / TƯ DUY === */
    'hơi thở': { min: 3, tolerance: 0.2, type: 'exact', name: 'phút', message: 'Thực hành hít thở sâu' },
  };

  // Tìm rule phù hợp
  let matchedRule = null;
  for (const [key, rule] of Object.entries(rules)) {
    if (unit.includes(key)) {
      matchedRule = rule;
      break;
    }
  }

  // Không khớp rule nào → chỉ kiểm tra duration không vượt quá 24h
  if (!matchedRule) {
    if (durationMinutes > 24 * 60) {
      return {
        isValid: false,
        message: `Thời gian ${Math.floor(durationMinutes / 60)} giờ là quá dài`,
        suggestion: 'Kiểm tra lại endTime'
      };
    }
    return { isValid: true };
  }

  //  Validate - CHỈ KIỂM TRA MIN (quá nhanh)
  if (matchedRule.type === 'exact') {
    const expectedDuration = matchedRule.multiplier
      ? quantity * matchedRule.multiplier
      : quantity;
    const minDuration = expectedDuration * (1 - (matchedRule.tolerance || 0.15));

    if (durationMinutes < minDuration) {
      const correctQuantity = Math.round(durationMinutes / (matchedRule.multiplier || 1));
      return {
        isValid: false,
        message: `Bạn ghi ${quantity} ${matchedRule.name} nhưng thực tế chỉ khoảng ${Math.floor(durationMinutes)} phút`,
        suggestion: `Nên ghi khoảng ${correctQuantity} ${matchedRule.name}`
      };
    }
  } else {
    // Default type: per_unit - chỉ check MIN
    const minDuration = quantity * matchedRule.min;

    if (durationMinutes < minDuration) {
      return {
        isValid: false,
        message: `${matchedRule.message} ${quantity} ${matchedRule.name} trong ${Math.round(durationMinutes)} phút là quá nhanh`,
        suggestion: `Tối thiểu ${Math.ceil(minDuration)} phút để hợp lý`
      };
    }
  }

  return { isValid: true };
}


// UPDATE HABIT STATS - TRONG CONTROLLER


export async function updateHabitStats(habitId, userId, checkAchievements = true) {
  try {
    const habit = await Habit.findById(habitId);
    if (!habit) return [];

    const trackings = await HabitTracking.find({ habitId, userId })
      .sort({ date: -1 })
      .lean();

    if (trackings.length === 0) {
      habit.currentStreak = 0;
      habit.longestStreak = 0;
      habit.totalCompletions = 0;
      await habit.save();
      return [];
    }

    const allCompleted = await HabitTracking.countDocuments({
      habitId,
      userId,
      status: 'completed'
    });
    habit.totalCompletions = allCompleted;

    const trackingMap = new Map();
    trackings.forEach(t => {
      const dateKey = new Date(t.date);
      dateKey.setUTCHours(0, 0, 0, 0);
      const key = dateKey.toISOString().split('T')[0];
      trackingMap.set(key, t);
    });

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const todayKey = today.toISOString().split('T')[0];

    const isFrozen =
      habit.streakProtection?.isFrozen &&
      habit.streakProtection?.frozenEndDate > new Date();

    let currentStreak = 0;
    let checkDate = new Date(today);
    let hasStartedStreak = false;

    for (let i = 0; i < 365; i++) {
      const dateKey = checkDate.toISOString().split('T')[0];
      const tracking = trackingMap.get(dateKey);
      
      const isCompleted = tracking && tracking.status === 'completed';
      const isFrozenDay = tracking && tracking.status === 'frozen';
      
      // SỬA: Kiểm tra isProtected VÀ protectionType
      const isProtectedDay = tracking && 
                            tracking.isProtected === true &&
                            (tracking.protectionType === 'shield' || tracking.protectionType === 'revive');

      const isInFrozenPeriod = isFrozen &&
        habit.streakProtection?.frozenStartDate &&
        habit.streakProtection?.frozenEndDate &&
        checkDate >= habit.streakProtection.frozenStartDate &&
        checkDate <= habit.streakProtection.frozenEndDate;

      // SỬA: Coi protected day như completed
      const countAsCompleted = isCompleted || isProtectedDay;

      if (countAsCompleted) {
        currentStreak++;
        hasStartedStreak = true;
        checkDate.setDate(checkDate.getDate() - 1);
        continue;
      }

      // Frozen logic
      if (isFrozenDay || isInFrozenPeriod) {
        if (hasStartedStreak) {
          checkDate.setDate(checkDate.getDate() - 1);
          continue;
        } else {
          break;
        }
      }

      // SỬA: Break nếu failed KHÔNG có protection
      if (!tracking || 
          (tracking.status === 'failed' && !tracking.isProtected) ||
          (tracking.status === 'skipped' && !tracking.isProtected)) {
        break;
      }
      
      // Continue nếu còn trường hợp khác
      checkDate.setDate(checkDate.getDate() - 1);
    }

    habit.currentStreak = currentStreak;

    if (currentStreak > (habit.longestStreak || 0)) {
      habit.longestStreak = currentStreak;
    }

    const thirtyDaysAgo = new Date(today);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const last30Days = trackings.filter(t => {
      const tDate = new Date(t.date);
      return tDate >= thirtyDaysAgo;
    });

    const completedLast30 = last30Days.filter(t => t.status === 'completed').length;
    const daysCount = Math.min(30, last30Days.length || 1);
    habit.completionRate = Math.round((completedLast30 / daysCount) * 100);

    await habit.save();

    if (!checkAchievements) {
      return [];
    }

    const newAchievements = await achievementService.checkAndUnlockAchievements(habitId, userId);
    
    return newAchievements;

  } catch (error) {
    console.error('Error in updateHabitStats:', error);
    return [];
  }
}

function calculateHistoryStats(trackings, habit) {
  const total = trackings.length;
  const completed = trackings.filter(t => t.status === 'completed').length;
  const skipped = trackings.filter(t => t.status === 'skipped').length;
  
  //  FIX: Chỉ tính failed KHÔNG có shield
  const failed = trackings.filter(t => t.status === 'failed' && !t.isProtected).length;
  const pending = trackings.filter(t => t.status === 'pending').length;

  const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;

  let averageProgress = 0;
  if (habit && habit.trackingMode === 'count') {
    const percents = trackings.map(t =>
      t.targetCount > 0 ? (t.completedCount / t.targetCount) * 100 : 0
    );
    averageProgress = percents.length
      ? Math.round(percents.reduce((a, b) => a + b, 0) / percents.length)
      : 0;
  } else {
    averageProgress = completionRate;
  }

  // Early return if no trackings
  if (total === 0) {
    return {
      total,
      completed,
      skipped,
      failed,
      pending,
      completionRate,
      averageProgress,
      currentStreak: 0,
      bestStreak: 0
    };
  }

  //  FIX: Tính dates từ completed HOẶC (failed + protected)
  const effectiveCompletedDates = trackings
    .filter(t => {
      // Completed hoặc failed có shield
      return t.status === 'completed' || (t.status === 'failed' && t.isProtected === true);
    })
    .map(t => {
      const d = new Date(t.date);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    })
    .sort((a, b) => a - b); // Sort ascending (oldest to newest)

  if (effectiveCompletedDates.length === 0) {
    return {
      total,
      completed,
      skipped,
      failed,
      pending,
      completionRate,
      averageProgress,
      currentStreak: 0,
      bestStreak: 0
    };
  }

  // === CALCULATE CURRENT STREAK ===
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayTime = today.getTime();

  let currentStreak = 0;
  let checkDate = todayTime;

  // Count backwards from today
  while (true) {
    if (effectiveCompletedDates.includes(checkDate)) {
      currentStreak++;
      checkDate -= 24 * 60 * 60 * 1000; // Go back 1 day
    } else {
      // If today has no record, check yesterday
      if (currentStreak === 0 && checkDate === todayTime) {
        checkDate -= 24 * 60 * 60 * 1000;
        continue;
      }
      break;
    }
  }

  // === CALCULATE BEST STREAK ===
  let bestStreak = 0;
  let tempStreak = 1;

  for (let i = 1; i < effectiveCompletedDates.length; i++) {
    const diffDays = Math.round(
      (effectiveCompletedDates[i] - effectiveCompletedDates[i - 1]) / (1000 * 60 * 60 * 24)
    );

    if (diffDays === 1) {
      // Consecutive day
      tempStreak++;
    } else {
      // Break in streak
      bestStreak = Math.max(bestStreak, tempStreak);
      tempStreak = 1;
    }
  }
  bestStreak = Math.max(bestStreak, tempStreak);

  return {
    total,
    completed,
    skipped,
    failed,
    pending,
    completionRate,
    averageProgress,
    currentStreak,
    bestStreak
  };
}

function groupTrackingData(trackings, groupBy, habit) {
  const groups = {};

  trackings.forEach(tracking => {
    let key;
    const date = new Date(tracking.date);

    if (groupBy === 'week') {
      const weekStart = new Date(date);
      weekStart.setDate(date.getDate() - date.getDay());
      key = weekStart.toISOString().split('T')[0];
    } else if (groupBy === 'month') {
      key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    } else {
      key = date.toISOString().split('T')[0];
    }

    if (!groups[key]) {
      groups[key] = {
        period: key,
        entries: [],
        completed: 0,
        total: 0,
        totalQuantity: 0
      };
    }

    groups[key].entries.push(tracking);
    groups[key].total++;
    if (tracking.status === 'completed') {
      groups[key].completed++;
    }
    groups[key].totalQuantity += tracking.completedCount || 0;
  });

  return Object.values(groups).map(group => ({
    ...group,
    completionRate: Math.round((group.completed / group.total) * 100),
    averagePerDay: Math.round(group.totalQuantity / group.total * 10) / 10
  }));
}


// @desc    Get habit statistics

const getHabitStats = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const { month, year } = req.query;
  const userId = req.user.id;

  const formatLocalDate = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const habit = await Habit.findOne({ _id: habitId, userId });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  await updateHabitStats(habitId, userId);

  const updatedHabit = await Habit.findById(habitId);

  // Get ALL tracking history
  const allTracking = await HabitTracking.find({
    userId,
    habitId
  }).sort({ date: -1 });

  const stats = calculateHistoryStats(allTracking, habit);

  let calendarMonth, calendarYear;

  if (month && year) {
    calendarMonth = parseInt(month);
    calendarYear = parseInt(year);
  } else {
    const now = new Date();
    calendarMonth = now.getMonth() + 1;
    calendarYear = now.getFullYear();
  }

  const startOfMonth = new Date(calendarYear, calendarMonth - 1, 1);
  startOfMonth.setHours(0, 0, 0, 0);

  const endOfMonth = new Date(calendarYear, calendarMonth, 0);
  endOfMonth.setHours(23, 59, 59, 999);

  const monthTracking = await HabitTracking.find({
    userId,
    habitId,
    date: { $gte: startOfMonth, $lte: endOfMonth }
  }).sort({ date: 1 });

  // Generate calendar grid
  const calendar = [];
  const currentDate = new Date(startOfMonth);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  while (currentDate <= endOfMonth) {
    const dayTracking = monthTracking.find(t => {
      const trackDate = new Date(t.date);
      return formatLocalDate(trackDate) === formatLocalDate(currentDate);
    });

    const isToday = currentDate.getTime() === today.getTime();
    const isFuture = currentDate > today;

    const calendarDay = {
      date: formatLocalDate(currentDate),
      day: currentDate.getDate(),
      dayOfWeek: currentDate.getDay(),
      isToday,
      isFuture
    };

    if (habit.trackingMode === 'check') {
      if (isFuture) {
        calendarDay.status = null;
      } else if (!dayTracking) {
        if (isToday) {
          calendarDay.status = 'pending';
        } else {
          calendarDay.status = 'failed';
        }
      } else {
        calendarDay.status = dayTracking.status;
        calendarDay.completedAt = dayTracking.completedAt;
        calendarDay.notes = dayTracking.notes;
        calendarDay.mood = dayTracking.mood;
        
        if (dayTracking.isProtected) {
          calendarDay.isProtected = true;
        }
      }
    }
    else if (habit.trackingMode === 'count') {
      if (isFuture) {
        calendarDay.status = null;
        calendarDay.progress = null;
      } else if (!dayTracking) {
        if (isToday) {
          calendarDay.status = 'pending';
          calendarDay.progress = { completed: 0, target: habit.targetCount || 0, percentage: 0 };
        } else {
          calendarDay.status = 'failed';
          calendarDay.progress = { completed: 0, target: habit.targetCount || 0, percentage: 0 };
        }
      } else {
        calendarDay.status = dayTracking.status;
        calendarDay.progress = {
          completed: dayTracking.completedCount || 0,
          target: dayTracking.targetCount || habit.targetCount || 0,
          percentage: dayTracking.targetCount > 0
            ? Math.round((dayTracking.completedCount / dayTracking.targetCount) * 100)
            : 0
        };
        calendarDay.completedAt = dayTracking.completedAt;
        calendarDay.notes = dayTracking.notes;
        calendarDay.mood = dayTracking.mood;
        
        if (dayTracking.isProtected) {
          calendarDay.isProtected = true;
        }
      }
    }

    calendar.push(calendarDay);
    currentDate.setDate(currentDate.getDate() + 1);
  }

  const statsData = {
    completed: stats.completed,
    failed: stats.failed,
    skipped: stats.skipped,
    total: stats.total,
    completionRate: stats.completionRate,
    averageProgress: stats.averageProgress
  };

  if (habit.trackingMode === 'count') {
    statsData.pending = allTracking.filter(t => t.status === 'pending').length;
    statsData.inProgress = allTracking.filter(t => t.status === 'in-progress').length;
  } else {
    statsData.pending = allTracking.filter(t => t.status === 'pending').length;
  }

  res.json({
    success: true,
    data: {
      habit: {
        id: habit._id,
        name: habit.name,
        icon: habit.icon,
        color: habit.color,
        frequency: habit.frequency,
        trackingMode: habit.trackingMode,
        ...(habit.trackingMode === 'count' && {
          targetCount: habit.targetCount,
          unit: habit.unit
        })
      },
      streaks: {
        current: updatedHabit.currentStreak,  //  Lấy từ habit đã update
        best: updatedHabit.longestStreak      //  Lấy từ habit đã update
      },
      stats: statsData,
      calendar: {
        month: calendarMonth,
        year: calendarYear,
        monthName: new Date(calendarYear, calendarMonth - 1).toLocaleString('vi-VN', { month: 'long' }),
        days: calendar
      }
    }
  });
});

// @desc    Get habit calendar (30 days tracking)

const getHabitCalendar = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const { days = 30, month, year } = req.query;

  const formatLocalDate = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const habit = await Habit.findOne({ _id: habitId, userId });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  let startDate, endDate;

  // Option 1: Get by month/year (cho calendar view)
  if (month && year) {
    startDate = new Date(year, month - 1, 1);
    startDate.setHours(0, 0, 0, 0);

    endDate = new Date(year, month, 0);
    endDate.setHours(23, 59, 59, 999);
  }
  // Option 2: Get last N days
  else {
    startDate = new Date();
    startDate.setDate(startDate.getDate() - parseInt(days) + 1);
    startDate.setHours(0, 0, 0, 0);

    endDate = new Date();
    endDate.setHours(23, 59, 59, 999);
  }

  const trackingData = await HabitTracking.find({
    userId,
    habitId,
    date: { $gte: startDate, $lte: endDate }
  }).sort({ date: 1 });

  // Generate calendar array
  const calendar = [];
  const currentDate = new Date(startDate);
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  while (currentDate <= endDate) {
    const dayTracking = trackingData.find(t => {
      const trackDate = new Date(t.date);
      return formatLocalDate(trackDate) === formatLocalDate(currentDate);
    });

    const isToday = currentDate.getTime() === today.getTime();
    const isFuture = currentDate > today;

    //  Build calendar day
    const calendarDay = {
      date: formatLocalDate(currentDate),
      dayOfWeek: currentDate.getDay(),
      isToday,
      isFuture
    };

    //  Logic khác nhau cho CHECK vs COUNT mode
    if (habit.trackingMode === 'check') {
      // === CHECK MODE ===
      if (isFuture) {
        calendarDay.status = null;
      } else if (!dayTracking) {
        calendarDay.status = isToday ? 'pending' : 'failed';
      } else {
        calendarDay.status = dayTracking.status;
        calendarDay.completedAt = dayTracking.completedAt;
        calendarDay.notes = dayTracking.notes;
        calendarDay.mood = dayTracking.mood;
      }
    }
    else if (habit.trackingMode === 'count') {
      // === COUNT MODE ===
      if (isFuture) {
        calendarDay.status = null;
        calendarDay.progress = null;
      } else if (!dayTracking) {
        calendarDay.status = isToday ? 'pending' : 'failed';
        calendarDay.progress = {
          completed: 0,
          target: habit.targetCount || 0,
          percentage: 0
        };
      } else {
        calendarDay.status = dayTracking.status;
        calendarDay.progress = {
          completed: dayTracking.completedCount || 0,
          target: dayTracking.targetCount || habit.targetCount || 0,
          percentage: dayTracking.targetCount > 0
            ? Math.round((dayTracking.completedCount / dayTracking.targetCount) * 100)
            : 0
        };
        calendarDay.completedAt = dayTracking.completedAt;
        calendarDay.notes = dayTracking.notes;
        calendarDay.mood = dayTracking.mood;
      }
    }

    calendar.push(calendarDay);
    currentDate.setDate(currentDate.getDate() + 1);
  }

  res.json({
    success: true,
    habit: {
      id: habit._id,
      name: habit.name,
      icon: habit.icon,
      color: habit.color,
      trackingMode: habit.trackingMode,
      ...(habit.trackingMode === 'count' && {
        targetCount: habit.targetCount,
        unit: habit.unit
      })
    },
    period: {
      start: formatLocalDate(startDate),
      end: formatLocalDate(endDate),
      totalDays: calendar.length
    },
    calendar
  });
});

// History
const getHabitHistory = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const {
    from,
    to,
    status,      // 'completed', 'skipped', 'failed', 'pending'
    groupBy,     // 'day', 'week', 'month'
    limit = 30,
    page = 1
  } = req.query;

  // Verify habit
  const habit = await Habit.findOne({ _id: habitId, userId });
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // Build query
  let query = { habitId, userId };

  // Date range filter
  if (from || to) {
    query.date = {};
    if (from) {
      const fromDate = new Date(from);
      fromDate.setHours(0, 0, 0, 0);
      query.date.$gte = fromDate;
    }
    if (to) {
      const toDate = new Date(to);
      toDate.setHours(23, 59, 59, 999);
      query.date.$lte = toDate;
    }
  } else {
    // Default: last 30 days
    const defaultFrom = new Date();
    defaultFrom.setDate(defaultFrom.getDate() - 30);
    defaultFrom.setHours(0, 0, 0, 0);
    query.date = { $gte: defaultFrom };
  }

  // Status filter
  if (status && ['completed', 'skipped', 'failed', 'pending'].includes(status)) {
    query.status = status;
  }

  // Get tracking data
  const trackings = await HabitTracking.find(query)
    .sort({ date: -1 })
    .limit(parseInt(limit))
    .skip((parseInt(page) - 1) * parseInt(limit))
    .lean();

  const total = await HabitTracking.countDocuments(query);

  // Group data if requested
  let result;
  if (groupBy) {
    result = groupTrackingData(trackings, groupBy, habit);
  } else {
    // Format individual entries
    result = await Promise.all(trackings.map(async (tracking) => {
      let subTrackings = [];

      // Get sub-trackings for count mode
      if (habit.trackingMode === 'count') {
        subTrackings = await HabitSubTracking.find({
          habitTrackingId: tracking._id
        }).lean();
      }

      return {
        date: tracking.date.toISOString().split('T')[0],
        status: tracking.status,
        completedAt: tracking.completedAt,
        completedCount: tracking.completedCount,
        targetCount: tracking.targetCount,
        progress: tracking.targetCount > 0
          ? Math.round((tracking.completedCount / tracking.targetCount) * 100)
          : 0,
        notes: tracking.notes || '',
        mood: tracking.mood || null,
        subTrackings: subTrackings.length > 0 ? subTrackings.map(sub => ({
          time: new Date(sub.startTime).toTimeString().slice(0, 5),
          endTime: sub.endTime ? new Date(sub.endTime).toTimeString().slice(0, 5) : null,
          quantity: sub.quantity,
          note: sub.note
        })) : []
      };
    }));
  }

  // Calculate statistics
  const stats = calculateHistoryStats(trackings, habit);

  res.json({
    success: true,
    habit: {
      id: habit._id,
      name: habit.name,
      icon: habit.icon,
      color: habit.color,
      trackingMode: habit.trackingMode,
      unit: habit.unit
    },
    filters: {
      from: from || null,
      to: to || null,
      status: status || 'all',
      groupBy: groupBy || 'none'
    },
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / parseInt(limit))
    },
    stats,
    history: result
  });
});
// dashboard - all habits history
const getAllHabitsHistory = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const {
    from,
    to,
    category,
    status,
    limit = 50
  } = req.query;

  // Build habit query
  let habitQuery = { userId, isActive: true };
  if (category) {
    habitQuery.category = category;
  }

  const habits = await Habit.find(habitQuery).lean();

  if (habits.length === 0) {
    return res.json({
      success: true,
      message: 'No active habits found',
      history: []
    });
  }

  // Build tracking query
  let trackingQuery = {
    userId,
    habitId: { $in: habits.map(h => h._id) }
  };

  // Date range
  if (from || to) {
    trackingQuery.date = {};
    if (from) {
      const fromDate = new Date(from);
      fromDate.setHours(0, 0, 0, 0);
      trackingQuery.date.$gte = fromDate;
    }
    if (to) {
      const toDate = new Date(to);
      toDate.setHours(23, 59, 59, 999);
      trackingQuery.date.$lte = toDate;
    }
  } else {
    // Default: last 7 days
    const defaultFrom = new Date();
    defaultFrom.setDate(defaultFrom.getDate() - 7);
    defaultFrom.setHours(0, 0, 0, 0);
    trackingQuery.date = { $gte: defaultFrom };
  }

  // Status filter
  if (status && ['completed', 'skipped', 'failed', 'pending'].includes(status)) {
    trackingQuery.status = status;
  }

  // Get all trackings
  const trackings = await HabitTracking.find(trackingQuery)
    .sort({ date: -1 })
    .limit(parseInt(limit))
    .lean();

  // Map habits for quick lookup
  const habitMap = {};
  habits.forEach(h => {
    habitMap[h._id.toString()] = h;
  });

  // Format results
  const formatted = trackings.map(t => {
    const habit = habitMap[t.habitId.toString()];
    return {
      date: t.date.toISOString().split('T')[0],
      habitId: t.habitId,
      habitName: habit?.name || 'Unknown',
      habitIcon: habit?.icon,
      habitColor: habit?.color,
      category: habit?.category,
      status: t.status,
      completedCount: t.completedCount,
      targetCount: t.targetCount,
      progress: t.targetCount > 0
        ? Math.round((t.completedCount / t.targetCount) * 100)
        : 0,
      completedAt: t.completedAt
    };
  });

  // Calculate overall stats
  const totalTracked = trackings.length;
  const completed = trackings.filter(t => t.status === 'completed').length;
  const completionRate = totalTracked > 0 ? Math.round((completed / totalTracked) * 100) : 0;

  res.json({
    success: true,
    filters: {
      from: from || null,
      to: to || null,
      category: category || 'all',
      status: status || 'all'
    },
    stats: {
      totalEntries: totalTracked,
      completed,
      completionRate,
      habitsTracked: habits.length
    },
    history: formatted
  });
});

// ==================== Templates & Suggestions ====================



// @desc    Get habit templates
const getHabitTemplates = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { category, difficulty, search, popular } = req.query;

  // Get user analysis to suggest relevant templates
  const userAnalysis = await UserAnalysis.findOne({ userId });

  let query = {};

  // Filter by category
  if (category) {
    query.category = category;
  } else if (userAnalysis && !search) {
    // Suggest templates based on user's top categories (if no search)
    const topCategories = Object.entries(userAnalysis.categoryScores)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 3)
      .map(([cat]) => cat);

    if (topCategories.length > 0) {
      query.category = { $in: topCategories };
    }
  }

  // Filter by difficulty
  if (difficulty) {
    query.difficulty = difficulty;
  }

  // Filter by popular
  if (popular === 'true') {
    query.isPopular = true;
  }

  // Search by name or description
  if (search) {
    query.$or = [
      { name: { $regex: search, $options: 'i' } },
      { description: { $regex: search, $options: 'i' } }
    ];
  }

  const templates = await HabitTemplate.find(query)
    .sort({ isPopular: -1, usageCount: -1 })
    .limit(50);

  res.json({
    success: true,
    count: templates.length,
    templates,
    userAnalysis: userAnalysis ? {
      topCategories: Object.entries(userAnalysis.categoryScores)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 3)
        .map(([category, score]) => ({ category, score }))
    } : null
  });
});


const createHabitFromTemplate = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { templateId } = req.params;
  const customizations = req.body?.customizations || req.body || {};

  // Lấy template
  const template = await HabitTemplate.findById(templateId);

  if (!template) {
    res.status(404);
    throw new Error('Template not found');
  }

  // Prepare habit data
  const habitData = {
    userId,
    // Basic Info
    name: customizations.name || template.name,
    description: customizations.description || template.description,
    category: template.category,
    icon: customizations.icon || template.icon,
    color: customizations.color || template.color,

    // Frequency & Tracking
    frequency: customizations.frequency || template.frequency,
    trackingMode: template.trackingMode,
    targetCount: customizations.targetCount || template.targetCount,
    unit: template.unit,

    // Habit Settings
    habitType: template.habitType,
    startDate: customizations.startDate ? new Date(customizations.startDate) : new Date(),

    // Custom Frequency (nếu frequency = 'custom')
    customFrequency: customizations.customFrequency,

    // Status
    isActive: true,
    isFromSuggestion: false,

    // Metadata
    templateId: template._id
  };

  // Validate custom frequency nếu cần
  if (habitData.frequency === 'custom' && !habitData.customFrequency) {
    res.status(400);
    throw new Error('Custom frequency is required when frequency is set to custom');
  }

  // Tạo habit mới
  const newHabit = await Habit.create(habitData);

  // Cập nhật usageCount của template
  await HabitTemplate.findByIdAndUpdate(templateId, {
    $inc: { usageCount: 1 }
  });

  // Populate để trả về đầy đủ thông tin
  const populatedHabit = await Habit.findById(newHabit._id);

  res.status(201).json({
    success: true,
    habit: populatedHabit,
    message: 'Habit created successfully from template'
  });
});



const getTemplateById = asyncHandler(async (req, res) => {
  const { templateId } = req.params;

  const template = await HabitTemplate.findById(templateId);

  if (!template) {
    res.status(404);
    throw new Error('Template not found');
  }

  res.json({
    success: true,
    template
  });
});

const getTemplatesByCategory = asyncHandler(async (req, res) => {
  const { category } = req.params;

  const templates = await HabitTemplate.find({ category })
    .sort({ isPopular: -1, usageCount: -1 });

  res.json({
    success: true,
    count: templates.length,
    category,
    templates
  });
});






// ==================== Dashboard & Reports ====================

// @desc    Get today's habits overview

const getTodayOverview = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Get active habits
  const habits = await Habit.find({ userId, isActive: true });

  // Get today's tracking
  const todayTracking = await HabitTracking.find({
    userId,
    date: today
  });

  const completedHabits = todayTracking.filter(t => t.status === 'completed').length;
  const totalHabits = habits.length;
  const completionRate = totalHabits > 0 ? Math.round((completedHabits / totalHabits) * 100) : 0;

  // Get current streaks
  const habitsWithStreaks = await Promise.all(habits.map(async (habit) => {
    const todayStatus = todayTracking.find(t => t.habitId.equals(habit._id));
    return {
      id: habit._id,
      name: habit.name,
      icon: habit.icon,
      color: habit.color,
      currentStreak: habit.currentStreak,
      todayCompleted: todayStatus ? todayStatus.status === 'completed' : false
    };
  }));

  res.json({
    success: true,
    overview: {
      totalHabits,
      completedToday: completedHabits,
      completionRate,
      habitsWithStreaks
    }
  });
});

// @desc    Get weekly report

const getWeeklyReport = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { weekOffset = 0 } = req.query; // 0 = current week, 1 = last week, etc.

  // Calculate week range
  const today = new Date();
  const startOfWeek = new Date(today);
  startOfWeek.setDate(today.getDate() - today.getDay() - (weekOffset * 7));
  startOfWeek.setHours(0, 0, 0, 0);

  const endOfWeek = new Date(startOfWeek);
  endOfWeek.setDate(startOfWeek.getDate() + 6);
  endOfWeek.setHours(23, 59, 59, 999);

  // Get active habits
  const habits = await Habit.find({ userId, isActive: true });

  // Get tracking data for the week
  const weeklyTracking = await HabitTracking.find({
    userId,
    date: { $gte: startOfWeek, $lte: endOfWeek }
  });

  // Calculate stats for each habit
  const habitStats = habits.map(habit => {
    const habitTrackings = weeklyTracking.filter(t =>
      t.habitId.equals(habit._id)
    );

    const completed = habitTrackings.filter(t => t.status === 'completed').length;
    const total = 7; // days in week
    const completionRate = Math.round((completed / total) * 100);

    return {
      habitId: habit._id,
      name: habit.name,
      icon: habit.icon,
      color: habit.color,
      completed,
      total,
      completionRate,
      trackings: habitTrackings.map(t => ({
        date: t.date.toISOString().split('T')[0],
        status: t.status,
        mood: t.mood
      }))
    };
  });

  // Overall week stats
  const totalCompletions = weeklyTracking.filter(t => t.status === 'completed').length;
  const totalPossible = habits.length * 7;
  const overallCompletionRate = totalPossible > 0 ? Math.round((totalCompletions / totalPossible) * 100) : 0;

  res.json({
    success: true,
    report: {
      week: {
        start: startOfWeek.toISOString().split('T')[0],
        end: endOfWeek.toISOString().split('T')[0]
      },
      overallStats: {
        totalCompletions,
        totalPossible,
        completionRate: overallCompletionRate,
        activeHabits: habits.length
      },
      habitStats
    }
  });
});

// @desc    Get habit  recommendations

const getHabitInsights = asyncHandler(async (req, res) => {
  const userId = req.user.id;

  try {
    const habits = await Habit.find({ userId, isActive: true });

    // Get recent tracking data (last 30 days)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const recentTracking = await HabitTracking.find({
      userId,
      date: { $gte: thirtyDaysAgo }
    });

    const insights = [];

    for (const habit of habits) {
      const habitTrackings = recentTracking.filter(t =>
        t.habitId.equals(habit._id)
      );

      // Calculate streaks
      const completedDays = habitTrackings
        .filter(t => t.status === 'completed')
        .sort((a, b) => b.date - a.date);

      let currentStreak = 0;
      let checkDate = new Date();
      checkDate.setHours(0, 0, 0, 0);

      for (const tracking of completedDays) {
        const trackingDate = new Date(tracking.date);
        trackingDate.setHours(0, 0, 0, 0);

        if (trackingDate.getTime() === checkDate.getTime()) {
          currentStreak++;
          checkDate.setDate(checkDate.getDate() - 1);
        } else {
          break;
        }
      }

      // Generate insights
      let insight = '';
      let type = 'info';

      if (currentStreak >= 7) {
        insight = `Tuyệt vời! Bạn đã duy trì thói quen "${habit.name}" được ${currentStreak} ngày liên tiếp.`;
        type = 'celebration';
      } else if (habit.completionRate < 50) {
        insight = `Thói quen "${habit.name}" cần được chú ý hơn. Hãy thử giảm mục tiêu hoặc thay đổi thời gian thực hiện.`;
        type = 'improvement';
      } else if (habit.completionRate >= 80) {
        insight = `Bạn đang làm rất tốt với thói quen "${habit.name}". Có thể thử thách thức bản thân hơn!`;
        type = 'encouragement';
      }

      if (insight) {
        insights.push({
          habitId: habit._id,
          habitName: habit.name,
          type,
          message: insight,
          data: {
            currentStreak,
            completionRate: habit.completionRate,
            totalCompletions: habit.totalCompletions
          }
        });
      }
    }

    res.json({
      success: true,
      insights
    });

  } catch (error) {
    console.error('Get insights error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to get habit insights'
    });
  }
});

//    Add habits from recommendations
const addHabitsFromRecommendations = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { habitIds, customizations } = req.body;

  // Validate input
  if (!Array.isArray(habitIds) || habitIds.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'habitIds must be a non-empty array'
    });
  }

  // Giới hạn tối đa 10 thói quen cùng lúc
  if (habitIds.length > 10) {
    return res.status(400).json({
      success: false,
      message: 'Cannot add more than 10 habits at once'
    });
  }

  // Lấy các habit suggestions
  const suggestions = await HabitSuggestion.find({
    _id: { $in: habitIds }
  });

  if (suggestions.length === 0) {
    return res.status(404).json({
      success: false,
      message: 'No valid habit suggestions found'
    });
  }

  // Kiểm tra xem user đã có những thói quen này chưa
  const existingHabits = await Habit.find({
    userId,
    suggestionId: { $in: habitIds },
    isActive: true
  });

  const existingIds = existingHabits.map(h => h.suggestionId?.toString());
  const duplicates = suggestions.filter(s => existingIds.includes(s._id.toString()));

  // Lấy số thứ tự hiện tại để sắp xếp
  const habitCount = await Habit.countDocuments({ userId, isActive: true });

  // Tạo các habits mới
  const newHabits = [];
  const errors = [];

  for (let i = 0; i < suggestions.length; i++) {
    const suggestion = suggestions[i];

    // Skip nếu đã tồn tại
    if (existingIds.includes(suggestion._id.toString())) {
      continue;
    }

    try {
      // Lấy customization cho từng habit (nếu có)
      const custom = customizations?.[suggestion._id.toString()] || {};

      // Map category từ suggestion sang habit category
      const categoryMap = {
        'health': 'health',
        'fitness': 'fitness',
        'learning': 'learning',
        'mindfulness': 'mindful',
        'productivity': 'learning',
        'social': 'social',
        'sleep': 'sleep'
      };

      const habitData = {
        userId,
        name: custom.name || suggestion.name,
        description: custom.description || suggestion.description,

        // UI Elements
        icon: custom.icon || suggestion.icon || '🎯',
        color: custom.color || suggestion.color || '#3B82F6',

        // Category - map từ suggestion category
        category: categoryMap[suggestion.category] || 'health',

        // Frequency
        frequency: custom.frequency || suggestion.frequency || 'daily',
        customFrequency: custom.customFrequency,

        // Tracking Mode
        trackingMode: suggestion.trackingMode || 'check',
        targetCount: suggestion.targetCount || 1,
        unit: suggestion.unit || '',

        // Type
        habitType: suggestion.habitType || 'build',

        // Dates
        startDate: custom.startDate ? new Date(custom.startDate) : new Date(),
        endDate: custom.endDate ? new Date(custom.endDate) : undefined,

        // Metadata
        isFromSuggestion: true,
        suggestionId: suggestion._id,
        order: habitCount + newHabits.length,

        // Status
        isActive: true
      };

      const newHabit = await Habit.create(habitData);
      newHabits.push(newHabit);

      // Cập nhật usage count của suggestion (nếu có)
      if (suggestion.usageCount !== undefined) {
        await HabitSuggestion.findByIdAndUpdate(suggestion._id, {
          $inc: { usageCount: 1 }
        });
      }

    } catch (error) {
      errors.push({
        suggestionId: suggestion._id,
        name: suggestion.name,
        reason: error.message
      });
    }
  }

  // Response
  const statusCode = newHabits.length > 0 ? 201 : 200;

  res.status(statusCode).json({
    success: true,
    message: newHabits.length > 0
      ? `Successfully added ${newHabits.length} habit(s)`
      : 'No new habits were added',
    data: {
      added: newHabits.length,
      total: habitIds.length,
      habits: newHabits,
      duplicates: duplicates.map(d => ({
        id: d._id,
        name: d.name,
        message: 'Already exists in your habits'
      })),
      errors
    }
  });
});

// @desc    Bulk update habits order

const updateHabitsOrder = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { habitOrders } = req.body; // [{ habitId, order }, ...]

  if (!Array.isArray(habitOrders)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid habit orders format'
    });
  }

  try {
    // Update each habit's order
    const updatePromises = habitOrders.map(({ habitId, order }) =>
      Habit.findOneAndUpdate(
        { _id: habitId, userId },
        { order },
        { new: true }
      )
    );

    await Promise.all(updatePromises);

    res.json({
      success: true,
      message: 'Habits order updated successfully'
    });
  } catch (error) {
    console.error('Update habits order error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update habits order'
    });
  }
});




// ==================== REMINDERS OPERATIONS ====================


const getHabitReminders = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;

  const habit = await Habit.findOne({ _id: habitId, userId });
  if (!habit) {
    return res.status(404).json({ success: false, message: 'Habit not found' });
  }

  const reminders = await HabitReminder.find({ habitId, userId }).sort({ time: 1 });

  res.json({
    success: true,
    habitName: habit.name,
    reminders
  });
});

//  Get today's reminders across all habits

const getTodayReminders = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const today = new Date().getDay(); // 0 = Sunday

  // Lấy reminder của hôm nay
  const reminders = await HabitReminder.find({
    userId,
    isActive: true,
    $or: [{ days: [] }, { days: today }]
  }).populate('habitId', 'name icon color');

  const formatted = reminders.map(r => ({
    reminderId: r._id,
    habitId: r.habitId?._id,
    habitName: r.habitId?.name,
    habitIcon: r.habitId?.icon,
    habitColor: r.habitId?.color,
    time: r.time,
    message: r.message,
    soundEnabled: r.soundEnabled,
    vibrationEnabled: r.vibrationEnabled
  }));

  // Sort by time ascending
  formatted.sort((a, b) => a.time.localeCompare(b.time));

  res.json({
    success: true,
    date: new Date().toISOString().split('T')[0],
    day: today,
    totalReminders: formatted.length,
    reminders: formatted
  });
});

// Add reminder to habit
const addHabitReminder = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const { time, days, message, soundEnabled, vibrationEnabled } = req.body;

  // Validate time format
  const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
  if (!time || !timeRegex.test(time)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid time format. Use HH:MM (e.g., 08:30)'
    });
  }

  // Validate days array
  if (days && (!Array.isArray(days) || days.some(d => d < 0 || d > 6))) {
    return res.status(400).json({
      success: false,
      message: 'Days must be an array of numbers between 0 (Sunday) and 6 (Saturday)'
    });
  }

  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({ success: false, message: 'Habit not found' });
  }

  // Limit 5 reminders per habit
  const count = await HabitReminder.countDocuments({ habitId, userId, isActive: true });
  if (count >= 5) {
    return res.status(400).json({
      success: false,
      message: 'Maximum 5 active reminders per habit allowed'
    });
  }

  const reminder = await HabitReminder.create({
    habitId,
    userId,
    time,
    days: days?.length ? days : [0, 1, 2, 3, 4, 5, 6],
    message: message || `Đã đến giờ thực hiện "${habit.name}"`,
    soundEnabled: soundEnabled ?? true,
    vibrationEnabled: vibrationEnabled ?? true,
    isActive: true
  });

  res.status(201).json({
    success: true,
    message: 'Reminder added successfully',
    reminder
  });
});

// Update reminder
const updateHabitReminder = asyncHandler(async (req, res) => {
  const { habitId, reminderId } = req.params;
  const userId = req.user.id;
  const updates = req.body;

  const reminder = await HabitReminder.findOne({ _id: reminderId, habitId, userId });
  if (!reminder) {
    return res.status(404).json({ success: false, message: 'Reminder not found' });
  }

  // Validate time if provided
  if (updates.time) {
    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (!timeRegex.test(updates.time)) {
      return res.status(400).json({ success: false, message: 'Invalid time format. Use HH:MM' });
    }
  }

  // Apply updates
  const allowed = ['time', 'days', 'message', 'isActive', 'soundEnabled', 'vibrationEnabled'];
  allowed.forEach(f => {
    if (updates[f] !== undefined) reminder[f] = updates[f];
  });

  await reminder.save();

  res.json({
    success: true,
    message: 'Reminder updated successfully',
    reminder
  });
});

// Delete reminder

const deleteHabitReminder = asyncHandler(async (req, res) => {
  const { habitId, reminderId } = req.params;
  const userId = req.user.id;

  const reminder = await HabitReminder.findOneAndDelete({ _id: reminderId, habitId, userId });
  if (!reminder) {
    return res.status(404).json({ success: false, message: 'Reminder not found' });
  }

  res.json({
    success: true,
    message: 'Reminder deleted successfully'
  });
});



// ==================== GOALS OPERATIONS ====================


const addHabitGoal = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const { type, target, unit, description, deadline, reward } = req.body;

  // Validate input
  if (!type || !target) {
    return res.status(400).json({
      success: false,
      message: 'Goal type and target are required'
    });
  }

  const validTypes = ['total_completions', 'streak', 'weekly_target', 'monthly_target', 'custom'];
  if (!validTypes.includes(type)) {
    return res.status(400).json({
      success: false,
      message: `Goal type must be one of: ${validTypes.join(', ')}`
    });
  }

  if (target < 1) {
    return res.status(400).json({
      success: false,
      message: 'Target must be at least 1'
    });
  }

  // Check habit existence
  const habit = await Habit.findOne({ _id: habitId, userId, isActive: true });
  if (!habit) {
    return res.status(404).json({ success: false, message: 'Habit not found' });
  }

  // Check goal limit
  const activeCount = await HabitGoal.countDocuments({ 
    habitId, 
    userId, 
    isCompleted: false 
  });
  
  if (activeCount >= 5) {
    return res.status(400).json({
      success: false,
      message: 'Maximum 5 active goals per habit allowed'
    });
  }

  // Compute initial "current" value based on goal type
  let current = 0;
  switch (type) {
    case 'total_completions':
      current = habit.totalCompletions || 0;
      break;
    case 'streak':
      current = habit.currentStreak || 0;
      break;
    case 'weekly_target':
    case 'monthly_target':
    case 'custom':
    default:
      current = 0;
  }

  // Create new goal
  const goal = await HabitGoal.create({
    habitId,
    userId,
    type,
    target,
    current,
    unit: unit || 'lần',
    description: description || '',
    deadline: deadline ? new Date(deadline) : null,
    reward: reward || ''
  });

  // Auto-complete if already reached target
  if (current >= target) {
    goal.isCompleted = true;
    goal.completedAt = new Date();
    await goal.save();
  }

  return res.status(201).json({
    success: true,
    message: goal.isCompleted ? 'Goal created and completed! 🎉' : 'Goal added successfully',
    goal
  });
});


const updateHabitGoal = asyncHandler(async (req, res) => {
  const { habitId, goalId } = req.params;
  const userId = req.user.id;
  const updates = req.body;

  const goal = await HabitGoal.findOne({ _id: goalId, habitId, userId });
  if (!goal) {
    return res.status(404).json({ success: false, message: 'Goal not found' });
  }

  // Prevent modifying completed goals
  if (goal.isCompleted) {
    return res.status(400).json({
      success: false,
      message: 'Cannot modify a completed goal'
    });
  }

  // Update allowed fields (NOT including 'type' to prevent logic errors)
  const allowed = ['target', 'unit', 'description', 'deadline', 'reward', 'current'];
  allowed.forEach(field => {
    if (updates[field] !== undefined) {
      goal[field] = updates[field];
    }
  });

  // Check if goal is now completed
  if (goal.current >= goal.target && !goal.isCompleted) {
    goal.isCompleted = true;
    goal.completedAt = new Date();
  }

  await goal.save();

  res.json({
    success: true,
    message: goal.isCompleted ? 'Goal completed! 🎉' : 'Goal updated successfully',
    goal
  });
});

const deleteHabitGoal = asyncHandler(async (req, res) => {
  const { habitId, goalId } = req.params;
  const userId = req.user.id;

  // Find and delete goal (habitId + userId ensures ownership)
  const goal = await HabitGoal.findOne({ _id: goalId, habitId, userId });
  if (!goal) {
    return res.status(404).json({
      success: false,
      message: 'Goal not found'
    });
  }

  await goal.deleteOne();

  res.json({
    success: true,
    message: 'Goal deleted successfully'
  });
});

const completeHabitGoal = asyncHandler(async (req, res) => {
  const { habitId, goalId } = req.params;
  const userId = req.user.id;

  const goal = await HabitGoal.findOne({ _id: goalId, habitId, userId });
  if (!goal) {
    return res.status(404).json({ success: false, message: 'Goal not found' });
  }

  if (goal.isCompleted) {
    return res.status(400).json({
      success: false,
      message: 'Goal already completed'
    });
  }

  goal.isCompleted = true;
  goal.completedAt = new Date();
  goal.current = goal.target;
  await goal.save();

  res.json({
    success: true,
    message: '🎉 Chúc mừng! Bạn đã hoàn thành mục tiêu!',
    goal,
    reward: goal.reward || null
  });
});


const getHabitGoals = asyncHandler(async (req, res) => {
  const { habitId } = req.params;
  const userId = req.user.id;
  const { status } = req.query; // 'active', 'completed', 'all'

  // Verify habit exists and get current stats
  const habit = await Habit.findOne(
    { _id: habitId, userId }, 
    'name currentStreak totalCompletions'
  );
  
  if (!habit) {
    return res.status(404).json({
      success: false,
      message: 'Habit not found'
    });
  }

  // Build query
  let query = { habitId, userId };
  
  if (status === 'active') {
    query.isCompleted = false;
  } else if (status === 'completed') {
    query.isCompleted = true;
  }

  // Get goals
  const goals = await HabitGoal.find(query).sort({ createdAt: -1 });

  // Calculate progress for each goal and auto-complete if needed
  const goalsWithProgress = await Promise.all(goals.map(async (goal) => {
    let currentValue = goal.current;

    // Update current value based on goal type
    switch (goal.type) {
      case 'total_completions':
        currentValue = habit.totalCompletions || 0;
        break;
      case 'streak':
        currentValue = habit.currentStreak || 0;
        break;
      // For weekly_target, monthly_target, custom - use stored current value
    }

    // Auto-complete goal if target is reached
    if (currentValue >= goal.target && !goal.isCompleted) {
      goal.isCompleted = true;
      goal.completedAt = new Date();
      goal.current = currentValue;
      await goal.save();
    }

    const progress = Math.min((currentValue / goal.target) * 100, 100);

    return {
      ...goal.toObject(),
      current: currentValue,
      progress: Math.round(progress),
      remaining: Math.max(goal.target - currentValue, 0)
    };
  }));

  // FIX: Calculate stats from goalsWithProgress (updated data), not goals (old data)
  res.json({
    success: true,
    habitName: habit.name,
    totalGoals: goalsWithProgress.length,
    activeGoals: goalsWithProgress.filter(g => !g.isCompleted).length,
    completedGoals: goalsWithProgress.filter(g => g.isCompleted).length,
    goals: goalsWithProgress
  });
});


const getUserGoalsOverview = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { status } = req.query;

  // Build query
  let query = { userId };
  
  if (status === 'active') {
    query.isCompleted = false;
  } else if (status === 'completed') {
    query.isCompleted = true;
  }

  // Get all goals for user
  const goals = await HabitGoal.find(query)
    .populate('habitId', 'name icon currentStreak totalCompletions')
    .sort({ createdAt: -1 });

  // Calculate progress for each goal and auto-complete if needed
  const goalsWithProgress = await Promise.all(goals.map(async (goal) => {
    if (!goal.habitId) {
      return null; // Skip if habit was deleted
    }

    let currentValue = goal.current;
    const habit = goal.habitId;

    // Update current value based on goal type
    switch (goal.type) {
      case 'total_completions':
        currentValue = habit.totalCompletions || 0;
        break;
      case 'streak':
        currentValue = habit.currentStreak || 0;
        break;
    }

    // Auto-complete goal if target is reached
    if (currentValue >= goal.target && !goal.isCompleted) {
      goal.isCompleted = true;
      goal.completedAt = new Date();
      goal.current = currentValue;
      await goal.save();
    }

    const progress = Math.min((currentValue / goal.target) * 100, 100);

    return {
      ...goal.toObject(),
      current: currentValue,
      progress: Math.round(progress),
      remaining: Math.max(goal.target - currentValue, 0),
      habitName: habit.name,
      habitIcon: habit.icon
    };
  }));
  
  const filteredGoals = goalsWithProgress.filter(Boolean);

  // Calculate statistics from filteredGoals (updated data)
  const totalGoals = filteredGoals.length;
  const activeGoals = filteredGoals.filter(g => !g.isCompleted).length;
  const completedGoals = filteredGoals.filter(g => g.isCompleted).length;
  const completionRate = totalGoals > 0 ? Math.round((completedGoals / totalGoals) * 100) : 0;

  // Goals expiring soon (within 7 days)
  const now = new Date();
  const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const expiringSoon = filteredGoals.filter(g => 
    !g.isCompleted && 
    g.deadline && 
    new Date(g.deadline) <= sevenDaysFromNow &&
    new Date(g.deadline) >= now
  );

  res.json({
    success: true,
    stats: {
      totalGoals,
      activeGoals,
      completedGoals,
      completionRate,
      expiringSoonCount: expiringSoon.length
    },
    goals: filteredGoals,
    expiringSoon
  });
});


const syncHabitGoals = asyncHandler(async (req, res) => {
  const userId = req.user.id;

  // Get all active goals for user
  const goals = await HabitGoal.find({ userId, isCompleted: false });

  // Get all user's habits
  const habits = await Habit.find({ userId, isActive: true });

  // Create a map for quick lookup
  const habitMap = {};
  habits.forEach(habit => {
    habitMap[habit._id.toString()] = habit;
  });

  let updatedCount = 0;
  let completedCount = 0;

  // Update each goal
  for (const goal of goals) {
    const habit = habitMap[goal.habitId.toString()];
    if (!habit) continue;

    let newCurrentValue = goal.current;
    let hasChanged = false;

    // Update current value based on goal type
    switch (goal.type) {
      case 'total_completions':
        newCurrentValue = habit.totalCompletions || 0;
        if (newCurrentValue !== goal.current) {
          goal.current = newCurrentValue;
          hasChanged = true;
        }
        break;
      case 'streak':
        newCurrentValue = habit.currentStreak || 0;
        if (newCurrentValue !== goal.current) {
          goal.current = newCurrentValue;
          hasChanged = true;
        }
        break;
    }

    // Check if goal should be marked as completed
    if (goal.current >= goal.target && !goal.isCompleted) {
      goal.isCompleted = true;
      goal.completedAt = new Date();
      hasChanged = true;
      completedCount++;
    }

    if (hasChanged) {
      await goal.save();
      updatedCount++;
    }
  }

  res.json({
    success: true,
    message: `Synced ${updatedCount} goals, ${completedCount} newly completed`,
    stats: {
      totalProcessed: goals.length,
      updated: updatedCount,
      completed: completedCount
    }
  });
});


export {
  getUserHabits,
  getHabitById,
  createHabit,
  updateHabit,
  deleteHabit,

  // Tracking
  trackHabit,
  getHabitTrackings,
  updateHabitTracking,
  deleteHabitTracking,
  deleteHabitTrackingDay,



  // History & Stats
  getHabitStats,
  getHabitHistory,
  getHabitCalendar,
  getTodayOverview,
  getWeeklyReport,
  getHabitInsights,
  updateHabitsOrder,

  // dashboard
  getAllHabitsHistory,

  // Templates & Suggestions
  createHabitFromTemplate,
  getHabitTemplates,
  getTemplateById,
  getTemplatesByCategory,
  addHabitsFromRecommendations,

  // Sub-tracking
  addHabitSubTracking,
  updateHabitSubTracking,
  deleteHabitSubTracking,
  getHabitSubTrackings,

  // Reminders
  addHabitReminder,
  updateHabitReminder,
  deleteHabitReminder,
  getHabitReminders,
  getTodayReminders,

  // Goals
  addHabitGoal,
  updateHabitGoal,
  completeHabitGoal,
  deleteHabitGoal,
  getHabitGoals,
  getUserGoalsOverview,
  syncHabitGoals
};
