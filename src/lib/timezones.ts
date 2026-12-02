export interface TimezoneOption {
  value: string;
  label: string;
}

export const ORGANIZATION_TIMEZONES: TimezoneOption[] = [
  { value: 'Asia/Kolkata', label: 'Asia/Kolkata — Indian Standard Time (IST, UTC+05:30)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles — Pacific Time (PT)' },
  { value: 'America/New_York', label: 'America/New_York — Eastern Time (ET)' },
  { value: 'Europe/London', label: 'Europe/London — UK (GMT/BST)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai — Gulf Standard Time (GST, UTC+04:00)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore — Singapore Time (SGT, UTC+08:00)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo — Japan Standard Time (JST, UTC+09:00)' },
  { value: 'Australia/Sydney', label: 'Australia/Sydney — Australian Eastern Time (AET)' },
  { value: 'UTC', label: 'UTC — Coordinated Universal Time' },
];
