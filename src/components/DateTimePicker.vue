<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { formatLocalTimeHHmm, toLocalDateTimeInput } from '../utils/date';

const props = defineProps<{
  modelValue?: string;
  placeholder?: string;
  iconType?: 'start' | 'end';
  disablePast?: boolean;
  minValue?: string;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', val: string): void;
}>();

const isOpen = ref(false);
const showTimePickerWheel = ref(false);
const pickerRef = ref<HTMLElement | null>(null);
const popoverRef = ref<HTMLElement | null>(null);
const popoverStyle = ref<Record<string, string>>({});

const updatePopoverPosition = () => {
  const trigger = pickerRef.value;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const popW = 280;
  const estH = showTimePickerWheel.value ? 470 : 355;
  const margin = 8;

  const spaceBelow = window.innerHeight - rect.bottom - margin;
  const spaceAbove = rect.top - margin;
  const openUp = spaceBelow < estH && spaceAbove > spaceBelow;

  const top = openUp
    ? Math.max(margin, rect.top - estH - 6)
    : Math.min(window.innerHeight - estH - margin, rect.bottom + 6);
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - popW - margin));

  popoverStyle.value = {
    position: 'fixed',
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    zIndex: '11000',
  };
};

const hourListRef = ref<HTMLElement | null>(null);
const minuteListRef = ref<HTMLElement | null>(null);

// 状态定义
const viewYear = ref(new Date().getFullYear());
const viewMonth = ref(new Date().getMonth()); // 0-11
const getNowHHmm = () => {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
};

const getNowMinuteStr = () => {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd}T${getNowHHmm()}`;
};

// 打开选择器时计算出的最早可选时间（minValue 与当前时刻取较晚者）
const activeMin = ref('');
const minDateStr = computed(() => (activeMin.value ? activeMin.value.slice(0, 10) : ''));
const minTimeStr = computed(() => (activeMin.value ? activeMin.value.slice(11, 16) : ''));
const minYear = computed(() => (activeMin.value ? Number(activeMin.value.slice(0, 4)) : null));
const minMonth = computed(() => (activeMin.value ? Number(activeMin.value.slice(5, 7)) - 1 : null));

const isDateDisabled = (dateStr: string) => !!minDateStr.value && dateStr < minDateStr.value;
const isTimeDisabled = (timeStr: string) =>
  !!minDateStr.value && selectedDateStr.value === minDateStr.value && timeStr < minTimeStr.value;
const isHourDisabled = (h: string) =>
  !!minDateStr.value && selectedDateStr.value === minDateStr.value && h < minTimeStr.value.slice(0, 2);
const isMinuteDisabled = (m: string) =>
  !!minDateStr.value &&
  selectedDateStr.value === minDateStr.value &&
  selectedHour.value === minTimeStr.value.slice(0, 2) &&
  m < minTimeStr.value.slice(3, 5);

const canGoPrevMonth = computed(() => {
  if (minYear.value === null || minMonth.value === null) return true;
  return viewYear.value > minYear.value || (viewYear.value === minYear.value && viewMonth.value > minMonth.value);
});
const canGoPrevYear = computed(() => minYear.value === null || viewYear.value > minYear.value);

const selectedDateStr = ref(''); // YYYY-MM-DD
const selectedTimeStr = ref(getNowHHmm()); // HH:mm

const selectedHour = ref(String(new Date().getHours()).padStart(2, '0'));
const selectedMinute = ref(String(new Date().getMinutes()).padStart(2, '0'));

// 保持 Hour / Minute 与 selectedTimeStr 同步
watch(selectedTimeStr, (newVal) => {
  if (newVal && newVal.includes(':')) {
    const [h, m] = newVal.split(':');
    selectedHour.value = h.padStart(2, '0');
    selectedMinute.value = m.padStart(2, '0');
  }
}, { immediate: true });

const updateTimeFromSelect = () => {
  selectedTimeStr.value = `${selectedHour.value}:${selectedMinute.value}`;
  applyChange();
};

const hoursArray = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const minutesArray = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

// 解析并格式化初始数据
const parseModelValue = () => {
  const localValue = toLocalDateTimeInput(props.modelValue);
  if (localValue) {
    const [d, t] = localValue.split('T');
    selectedDateStr.value = d;
    selectedTimeStr.value = t;
    const dateObj = new Date(localValue);
    viewYear.value = dateObj.getFullYear();
    viewMonth.value = dateObj.getMonth();
    return;
  }
  
  // 默认今天与当前时刻
  const today = new Date();
  const yyyy = today.getFullYear();
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const dd = String(today.getDate()).padStart(2, '0');
  
  selectedDateStr.value = `${yyyy}-${mm}-${dd}`;
  selectedTimeStr.value = getNowHHmm();
  viewYear.value = today.getFullYear();
  viewMonth.value = today.getMonth();
};

const formatDisplay = computed(() => {
  if (!props.modelValue) return '';
  const d = new Date(props.modelValue);
  if (isNaN(d.getTime())) return props.modelValue;
  
  const now = new Date();
  
  const isToday = d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow = d.getDate() === tomorrow.getDate() && d.getMonth() === tomorrow.getMonth() && d.getFullYear() === tomorrow.getFullYear();
  
  const displayTime = formatLocalTimeHHmm(d);
  if (isToday) return `今天 ${displayTime}`;
  if (isTomorrow) return `明天 ${displayTime}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${displayTime}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${displayTime}`;
});

// 切换年份与月份
const prevYear = () => {
  if (!canGoPrevYear.value) return;
  viewYear.value--;
};

const nextYear = () => {
  viewYear.value++;
};

const prevMonth = () => {
  if (!canGoPrevMonth.value) return;
  if (viewMonth.value === 0) {
    viewMonth.value = 11;
    viewYear.value--;
  } else {
    viewMonth.value--;
  }
};

const nextMonth = () => {
  if (viewMonth.value === 11) {
    viewMonth.value = 0;
    viewYear.value++;
  } else {
    viewMonth.value++;
  }
};

// 滚轮与触摸/拖拽滑动切月
let wheelCooldown = false;
const handleGridWheel = (e: WheelEvent) => {
  if (wheelCooldown) return;
  if (e.deltaY > 0 || e.deltaX > 0) {
    nextMonth();
    wheelCooldown = true;
    setTimeout(() => { wheelCooldown = false; }, 220);
  } else if (e.deltaY < 0 || e.deltaX < 0) {
    prevMonth();
    wheelCooldown = true;
    setTimeout(() => { wheelCooldown = false; }, 220);
  }
};

let touchStartX = 0;
let touchStartY = 0;
const handleTouchStart = (e: TouchEvent) => {
  if (e.touches.length > 0) {
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
  }
};

const handleTouchEnd = (e: TouchEvent) => {
  if (e.changedTouches.length > 0) {
    const deltaX = e.changedTouches[0].clientX - touchStartX;
    const deltaY = e.changedTouches[0].clientY - touchStartY;
    if (Math.abs(deltaX) > 25 && Math.abs(deltaX) > Math.abs(deltaY)) {
      if (deltaX < 0) {
        nextMonth();
      } else {
        prevMonth();
      }
    }
  }
};

let dragStartX = 0;
let isDragging = false;
const handleMouseDown = (e: MouseEvent) => {
  dragStartX = e.clientX;
  isDragging = true;
};

const handleMouseUp = (e: MouseEvent) => {
  if (!isDragging) return;
  isDragging = false;
  const deltaX = e.clientX - dragStartX;
  if (Math.abs(deltaX) > 35) {
    if (deltaX < 0) {
      nextMonth();
    } else {
      prevMonth();
    }
  }
};

// 计算日历网格
interface CalendarCell {
  dateStr: string;
  dayNum: number;
  isCurrentMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  isDisabled: boolean;
}

const weekHeaders = ['一', '二', '三', '四', '五', '六', '日'];

const calendarCells = computed<CalendarCell[]>(() => {
  const cells: CalendarCell[] = [];
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

  const firstDay = new Date(viewYear.value, viewMonth.value, 1);
  let firstDayOfWeek = firstDay.getDay();
  if (firstDayOfWeek === 0) firstDayOfWeek = 7;

  // 上月填充
  const prevMonthLastDate = new Date(viewYear.value, viewMonth.value, 0).getDate();
  for (let i = firstDayOfWeek - 1; i > 0; i--) {
    const d = prevMonthLastDate - i + 1;
    const pMonth = viewMonth.value === 0 ? 11 : viewMonth.value - 1;
    const pYear = viewMonth.value === 0 ? viewYear.value - 1 : viewYear.value;
    const dateStr = `${pYear}-${String(pMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({
      dateStr,
      dayNum: d,
      isCurrentMonth: false,
      isToday: dateStr === todayStr,
      isSelected: dateStr === selectedDateStr.value,
      isDisabled: isDateDisabled(dateStr)
    });
  }

  // 当月天数
  const daysInMonth = new Date(viewYear.value, viewMonth.value + 1, 0).getDate();
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${viewYear.value}-${String(viewMonth.value + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({
      dateStr,
      dayNum: d,
      isCurrentMonth: true,
      isToday: dateStr === todayStr,
      isSelected: dateStr === selectedDateStr.value,
      isDisabled: isDateDisabled(dateStr)
    });
  }

  // 下月填充
  const remaining = (7 - (cells.length % 7)) % 7;
  for (let d = 1; d <= remaining; d++) {
    const nMonth = viewMonth.value === 11 ? 0 : viewMonth.value + 1;
    const nYear = viewMonth.value === 11 ? viewYear.value + 1 : viewYear.value;
    const dateStr = `${nYear}-${String(nMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({
      dateStr,
      dayNum: d,
      isCurrentMonth: false,
      isToday: dateStr === todayStr,
      isSelected: dateStr === selectedDateStr.value,
      isDisabled: isDateDisabled(dateStr)
    });
  }

  return cells;
});

const selectCell = (cell: CalendarCell) => {
  if (cell.isDisabled) return;
  selectedDateStr.value = cell.dateStr;
  applyChange();
};

// 快捷选项
const setQuickOption = (type: 'today' | 'tomorrow' | 'nextWeek') => {
  const d = new Date();
  if (type === 'tomorrow') {
    d.setDate(d.getDate() + 1);
  } else if (type === 'nextWeek') {
    d.setDate(d.getDate() + 7);
  }
  
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  selectedDateStr.value = `${yyyy}-${mm}-${dd}`;
  viewYear.value = d.getFullYear();
  viewMonth.value = d.getMonth();
  if (isTimeDisabled(selectedTimeStr.value)) {
    selectedTimeStr.value = minTimeStr.value;
  }
  applyChange();
};

// 快捷常用时刻
const quickTimes = ['09:00', '12:00', '14:00', '18:00', '21:00'];
const setQuickTime = (t: string) => {
  if (isTimeDisabled(t)) return;
  selectedTimeStr.value = t;
  applyChange();
};

const applyChange = () => {
  if (selectedDateStr.value && selectedTimeStr.value) {
    let value = `${selectedDateStr.value}T${selectedTimeStr.value}`;
    if (activeMin.value && value < activeMin.value) {
      value = activeMin.value;
      selectedDateStr.value = value.slice(0, 10);
      selectedTimeStr.value = value.slice(11, 16);
    }
    emit('update:modelValue', value);
  }
};

const handleConfirm = () => {
  applyChange();
  isOpen.value = false;
};

const toggleOpen = () => {
  if (!isOpen.value) {
    parseModelValue();
    const normalizedMin = props.minValue ? toLocalDateTimeInput(props.minValue) : '';
    const nowMin = props.disablePast ? getNowMinuteStr() : '';
    if (nowMin && normalizedMin) {
      activeMin.value = normalizedMin > nowMin ? normalizedMin : nowMin;
    } else {
      activeMin.value = nowMin || normalizedMin;
    }

    if (activeMin.value) {
      if (
        selectedDateStr.value &&
        selectedTimeStr.value &&
        `${selectedDateStr.value}T${selectedTimeStr.value}` < activeMin.value
      ) {
        selectedDateStr.value = activeMin.value.slice(0, 10);
        selectedTimeStr.value = activeMin.value.slice(11, 16);
      }
      const minDate = new Date(activeMin.value);
      if (
        viewYear.value < minDate.getFullYear() ||
        (viewYear.value === minDate.getFullYear() && viewMonth.value < minDate.getMonth())
      ) {
        viewYear.value = minDate.getFullYear();
        viewMonth.value = minDate.getMonth();
      }
    }
    showTimePickerWheel.value = false;
  }
  isOpen.value = !isOpen.value;
  if (isOpen.value) {
    nextTick(updatePopoverPosition);
  }
};

const toggleTimeWheel = () => {
  showTimePickerWheel.value = !showTimePickerWheel.value;
  nextTick(() => {
    updatePopoverPosition();
    if (showTimePickerWheel.value) {
      scrollToActiveItems();
    }
  });
};

const scrollToActiveItems = () => {
  if (hourListRef.value) {
    const activeHourEl = hourListRef.value.querySelector('.wheel-item.active') as HTMLElement;
    if (activeHourEl) {
      hourListRef.value.scrollTop = activeHourEl.offsetTop - hourListRef.value.clientHeight / 2 + activeHourEl.clientHeight / 2;
    }
  }
  if (minuteListRef.value) {
    const activeMinEl = minuteListRef.value.querySelector('.wheel-item.active') as HTMLElement;
    if (activeMinEl) {
      minuteListRef.value.scrollTop = activeMinEl.offsetTop - minuteListRef.value.clientHeight / 2 + activeMinEl.clientHeight / 2;
    }
  }
};

const selectHourItem = (h: string) => {
  if (isHourDisabled(h)) return;
  selectedHour.value = h;
  if (isMinuteDisabled(selectedMinute.value)) {
    selectedMinute.value = minTimeStr.value.slice(3, 5);
  }
  updateTimeFromSelect();
};

const selectMinuteItem = (m: string) => {
  if (isMinuteDisabled(m)) return;
  selectedMinute.value = m;
  updateTimeFromSelect();
};

const clearValue = (e: Event) => {
  e.stopPropagation();
  emit('update:modelValue', '');
  isOpen.value = false;
};

// 点击外部或按 Esc 关闭
const handleClickOutside = (e: MouseEvent) => {
  if (!isOpen.value) return;
  const target = e.target as Node;
  if (
    pickerRef.value &&
    !pickerRef.value.contains(target) &&
    (!popoverRef.value || !popoverRef.value.contains(target))
  ) {
    isOpen.value = false;
  }
};

const handleKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && isOpen.value) {
    e.stopPropagation();
    isOpen.value = false;
  }
};

const handleViewportChange = () => {
  if (isOpen.value) updatePopoverPosition();
};

onMounted(() => {
  document.addEventListener('click', handleClickOutside);
  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('resize', handleViewportChange);
  window.addEventListener('scroll', handleViewportChange, true);
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
  window.removeEventListener('keydown', handleKeydown);
  window.removeEventListener('resize', handleViewportChange);
  window.removeEventListener('scroll', handleViewportChange, true);
});
</script>

<template>
  <div class="custom-date-picker" ref="pickerRef">
    <!-- Trigger Button -->
    <div class="picker-trigger" :class="{ 'is-active': isOpen, 'has-value': !!modelValue }" @click="toggleOpen">
      <span class="picker-label">
        {{ formatDisplay || placeholder || '时间' }}
      </span>

      <svg v-if="modelValue" class="clear-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" @click="clearValue" title="清除">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
      <svg v-else class="arrow-icon" :class="{ open: isOpen }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="6 9 12 15 18 9"></polyline>
      </svg>
    </div>

    <!-- Modern Dropdown Popover (teleported to body to prevent scroll-container clipping) -->
    <Teleport to="body">
      <Transition name="popover-zoom">
        <div v-if="isOpen" ref="popoverRef" class="picker-popover" :style="popoverStyle" @click.stop>
        <!-- 顶部快捷 Quick Picks -->
        <div class="quick-header">
          <button class="quick-chip" @click="setQuickOption('today')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"></circle></svg>
            今天
          </button>
          <button class="quick-chip" @click="setQuickOption('tomorrow')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M12 5l7 7-7 7"></path></svg>
            明天
          </button>
          <button class="quick-chip" @click="setQuickOption('nextWeek')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="13 17 18 12 13 7"></polyline><polyline points="6 17 11 12 6 7"></polyline></svg>
            下周
          </button>
        </div>

        <div class="divider"></div>

        <!-- 极简日历标头与翻页 -->
        <div class="calendar-nav">
          <span class="month-year-text">{{ viewYear }}年 {{ viewMonth + 1 }}月</span>
          <div class="nav-btns">
            <button class="nav-btn" :disabled="!canGoPrevYear" @click="prevYear" title="上一年">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="11 18 5 12 11 6"></polyline><polyline points="18 18 12 12 18 6"></polyline></svg>
            </button>
            <button class="nav-btn" :disabled="!canGoPrevMonth" @click="prevMonth" title="上个月">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"></polyline></svg>
            </button>
            <button class="nav-btn" @click="nextMonth" title="下个月">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>
            </button>
            <button class="nav-btn" @click="nextYear" title="下一年">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="13 18 19 12 13 6"></polyline><polyline points="6 18 12 12 6 6"></polyline></svg>
            </button>
          </div>
        </div>

        <!-- 日历星期标头 -->
        <div class="week-grid">
          <span v-for="w in weekHeaders" :key="w" class="week-cell">{{ w }}</span>
        </div>

        <!-- 日历天数网格 (支持鼠标滚轮、触屏手势、鼠标左右拖拽滑动切换月份) -->
        <div 
          class="days-grid"
          @wheel.prevent="handleGridWheel"
          @touchstart="handleTouchStart"
          @touchend="handleTouchEnd"
          @mousedown="handleMouseDown"
          @mouseup="handleMouseUp"
        >
          <button 
            v-for="(cell, idx) in calendarCells" 
            :key="idx" 
            class="day-cell"
            :class="{ 
              'other-month': !cell.isCurrentMonth, 
              'is-today': cell.isToday, 
              'is-selected': cell.isSelected,
              'is-disabled': cell.isDisabled
            }"
            :disabled="cell.isDisabled"
            @click="selectCell(cell)"
          >
            {{ cell.dayNum }}
          </button>
        </div>

        <div class="divider"></div>

        <!-- 底部时刻快捷与纯自定义双列时间下拉框 -->
        <div class="time-section">
          <div class="time-chips-grid">
            <button 
              v-for="t in quickTimes" 
              :key="t" 
              class="time-chip"
              :class="{ selected: selectedTimeStr === t }"
              :disabled="isTimeDisabled(t)"
              @click="setQuickTime(t)"
            >
              {{ t }}
            </button>
          </div>

          <div class="time-footer-row">
            <!-- 触发展开/折叠参照日历风格的纯自定义双列时间下拉面板 -->
            <button class="custom-time-trigger" :class="{ active: showTimePickerWheel }" @click="toggleTimeWheel">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
              <span>{{ selectedHour }}:{{ selectedMinute }}</span>
              <svg class="trigger-chevron" :class="{ open: showTimePickerWheel }" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </button>
            
            <button class="confirm-btn" @click="handleConfirm">确定</button>
          </div>

          <!-- 完全参照日历 UI 风格设计的纯自定义双列时间选择下拉面板 -->
          <Transition name="wheel-expand">
            <div v-if="showTimePickerWheel" class="time-wheel-panel">
              <div class="wheel-column">
                <div class="column-title">小时</div>
                <div class="scroll-list" ref="hourListRef">
                  <div 
                    v-for="h in hoursArray" 
                    :key="h" 
                    class="wheel-item"
                    :class="{ active: selectedHour === h, 'is-disabled': isHourDisabled(h) }"
                    @click="selectHourItem(h)"
                  >
                    {{ h }}
                  </div>
                </div>
              </div>

              <div class="column-divider"></div>

              <div class="wheel-column">
                <div class="column-title">分钟</div>
                <div class="scroll-list" ref="minuteListRef">
                  <div 
                    v-for="m in minutesArray" 
                    :key="m" 
                    class="wheel-item"
                    :class="{ active: selectedMinute === m, 'is-disabled': isMinuteDisabled(m) }"
                    @click="selectMinuteItem(m)"
                  >
                    {{ m }}
                  </div>
                </div>
              </div>
            </div>
          </Transition>
        </div>
      </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.custom-date-picker {
  position: relative;
  display: inline-block;
}

.picker-trigger {
  display: flex;
  align-items: center;
  gap: 4px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  user-select: none;
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.picker-trigger:hover {
  border-color: var(--primary-color);
  background-color: var(--bg-main);
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.08);
}

.picker-trigger.is-active {
  border-color: var(--primary-color);
  box-shadow: 0 0 0 2px var(--primary-light);
  background-color: var(--bg-main);
}

.picker-icon {
  width: 15px;
  height: 15px;
  color: var(--text-muted);
  transition: color 0.2s;
}

.picker-trigger:hover .picker-icon,
.picker-trigger.has-value .picker-icon {
  color: var(--primary-color);
}

.picker-label {
  font-size: 13px;
  color: var(--text-muted);
  white-space: nowrap;
}

.picker-trigger.has-value .picker-label {
  color: var(--text-main);
  font-weight: 500;
}

.arrow-icon, .clear-icon {
  width: 14px;
  height: 14px;
  color: var(--text-muted);
  transition: transform 0.2s, color 0.2s;
  margin-left: 2px;
}

.arrow-icon.open {
  transform: rotate(180deg);
}

.clear-icon:hover {
  color: var(--danger-color);
}

/* Popover Card (position set dynamically via fixed viewport clamping) */
.picker-popover {
  position: fixed;
  z-index: 11000;
  width: 280px;
  background: var(--bg-main);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  padding: 12px;
  box-shadow: 0 16px 36px -8px rgba(0, 0, 0, 0.16), 0 4px 12px rgba(0, 0, 0, 0.06);
  backdrop-filter: blur(16px);
  box-sizing: border-box;
}

.divider {
  height: 1px;
  background: var(--border-color);
  margin: 10px 0;
  opacity: 0.7;
}

/* 顶部 Quick Chips */
.quick-header {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
}

.quick-chip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 5px 0;
  font-size: 11.5px;
  color: var(--text-main);
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.15s;
}

.quick-chip:hover {
  background: var(--primary-color);
  color: #ffffff;
  border-color: var(--primary-color);
}

/* 日历 Header */
.calendar-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  padding: 0 4px;
}

.month-year-text {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-main);
}

.nav-btns {
  display: flex;
  gap: 4px;
}

.nav-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.nav-btn {
  background: transparent;
  border: none;
  border-radius: 6px;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  cursor: pointer;
  transition: all 0.2s;
}

.nav-btn:hover {
  background: var(--bg-sidebar);
  color: var(--text-main);
}

/* 日历 Week & Days */
.week-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  text-align: center;
  margin-bottom: 4px;
}

.week-cell {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted);
  padding: 4px 0;
}

.days-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
}

.day-cell {
  background: transparent;
  border: none;
  height: 30px;
  border-radius: 50%;
  font-size: 12px;
  color: var(--text-main);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s;
}

.day-cell:hover:not(.is-selected) {
  background: var(--bg-sidebar);
  color: var(--primary-color);
}

.day-cell.other-month {
  color: var(--text-muted);
  opacity: 0.4;
}

.day-cell.is-today:not(.is-selected) {
  font-weight: 700;
  color: var(--primary-color);
  border: 1px solid var(--primary-color);
}

.day-cell.is-selected {
  background: var(--primary-color);
  color: #ffffff;
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(99, 102, 241, 0.4);
}

.day-cell.is-disabled {
  opacity: 0.25;
  cursor: not-allowed;
}

.day-cell.is-disabled:hover {
  background: transparent;
  color: var(--text-muted);
}

/* 时间选择区域 */
.time-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.time-chips-grid {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
}

.time-chip {
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 4px 0;
  font-size: 11px;
  text-align: center;
  color: var(--text-main);
  cursor: pointer;
  transition: all 0.15s;
}

.time-chip:hover {
  border-color: var(--primary-color);
  color: var(--primary-color);
}

.time-chip.selected {
  background: var(--primary-color);
  color: #ffffff;
  border-color: var(--primary-color);
}

.time-chip:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.time-footer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.custom-time-trigger {
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-main);
  cursor: pointer;
  transition: all 0.15s;
  flex: 1;
}

.custom-time-trigger:hover,
.custom-time-trigger.active {
  border-color: var(--primary-color);
  color: var(--primary-color);
  background: var(--bg-main);
}

.trigger-chevron {
  margin-left: auto;
  transition: transform 0.2s;
}

.trigger-chevron.open {
  transform: rotate(180deg);
}

/* 完全参照日历 UI 风格打造的自定义双列时间选择下拉列表 */
.time-wheel-panel {
  display: flex;
  background: var(--bg-sidebar);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 8px 4px;
  margin-top: 4px;
  height: 150px;
  box-shadow: inset 0 2px 4px rgba(0,0,0,0.05);
}

.wheel-column {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  overflow: hidden;
}

.column-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  margin-bottom: 6px;
  text-transform: uppercase;
}

.scroll-list {
  width: 100%;
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  scroll-behavior: smooth;
}

/* 精致自定义内嵌滚动条 */
.scroll-list::-webkit-scrollbar {
  width: 4px;
}
.scroll-list::-webkit-scrollbar-thumb {
  background: var(--border-color);
  border-radius: 2px;
}

.wheel-item {
  width: 100%;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-main);
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.15s;
}

.wheel-item:hover:not(.active) {
  background: var(--bg-main);
  color: var(--primary-color);
}

/* 参照日历 is-selected 选中的全酷主题风格 */
.wheel-item.active {
  background: var(--primary-color);
  color: #ffffff;
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(99, 102, 241, 0.4);
}

.wheel-item.is-disabled {
  opacity: 0.3;
  cursor: not-allowed;
  pointer-events: none;
}

.column-divider {
  width: 1px;
  background: var(--border-color);
  margin: 12px 0 4px;
  opacity: 0.6;
}

.confirm-btn {
  background: var(--primary-color);
  color: #ffffff;
  border: none;
  border-radius: 6px;
  padding: 5px 16px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.2s;
  white-space: nowrap;
}

.confirm-btn:hover {
  background: var(--primary-hover);
}

/* Dropdown / Wheel Animations */
.popover-zoom-enter-active,
.popover-zoom-leave-active {
  transition: all 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}
.popover-zoom-enter-from,
.popover-zoom-leave-to {
  opacity: 0;
  transform: scale(0.95) translateY(-4px);
}

.wheel-expand-enter-active,
.wheel-expand-leave-active {
  transition: all 0.2s ease;
}
.wheel-expand-enter-from,
.wheel-expand-leave-to {
  opacity: 0;
  max-height: 0;
  overflow: hidden;
  margin-top: 0;
  padding: 0;
}

/* Dark mode overrides */
:global(.dark) .picker-popover {
  background: var(--bg-sidebar);
  box-shadow: 0 16px 36px -8px rgba(0, 0, 0, 0.6);
}

:global(.dark) .quick-chip,
:global(.dark) .time-chip,
:global(.dark) .custom-time-trigger {
  background: var(--bg-main);
}

:global(.dark) .time-wheel-panel {
  background: var(--bg-main);
}
</style>
