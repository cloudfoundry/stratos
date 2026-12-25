import { HttpErrorResponse } from '@angular/common/http';
import { addDays, format, setHours, setMinutes } from 'date-fns';
import { extractHttpErrorMessage } from '@stratosui/store';

import {
  AppAutoscalerMetricDataPoint,
  AppAutoscalerMetricLegend,
  AppAutoscalerMetricMapInfo,
  AppScalingRule,
  AppScalingTrigger,
} from '../../store/app-autoscaler.types';


export class AutoscalerConstants {
  public static S2NS = 1000000000;
  public static MetricTypes = ['memoryused', 'memoryutil', 'responsetime', 'throughput', 'cpu', 'cpuutil', 'disk', 'diskutil'];
  // Utilization metrics: their charts are drawn on a 0-100 scale.
  public static MetricPercentageTypes = ['memoryutil', 'cpuutil', 'diskutil'];
  // The autoscaler's default threshold limits (an operator can change
  // them; its validation message covers that case). Lower bound is 1.
  public static MetricThresholdMax: { [metricName: string]: number } = {
    memoryutil: 100, cpu: 100, cpuutil: 100, diskutil: 100, disk: 2048,
  };
  public static ScaleTypes = ['upper', 'lower'];
  public static UpperOperators = ['>', '>='];
  public static LowerOperators = ['<', '<='];
  public static WeekdayOptions = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  public static MonthdayOptions = (() => {
    const days = [];
    for (let i = 0; i < 31; i++) {
      days[i] = i + 1;
    }
    return days;
  })();

  public static normalColor = 'rgba(90,167,0,0.6)';
  public static MomentFormateDate = 'yyyy-MM-dd';
  public static MomentFormateDateTimeT = "yyyy-MM-dd'T'HH:mm";
  public static MomentFormateTime = 'HH:mm';
  public static MomentFormateTimeS = 'HH:mm:ss';

  public static PolicyDefaultSetting = {
    breach_duration_secs_default: 120,
    breach_duration_secs_min: 60,
    breach_duration_secs_max: 3600,
    cool_down_secs_default: 300,
    cool_down_secs_min: 60,
    cool_down_secs_max: 3600,
  };
  public static PolicyDefaultTrigger = {
    metric_type: 'memoryused',
    breach_duration_secs: AutoscalerConstants.PolicyDefaultSetting.breach_duration_secs_default,
    threshold: 10,
    operator: '<=',
    cool_down_secs: AutoscalerConstants.PolicyDefaultSetting.cool_down_secs_default,
    adjustment: '-1'
  };
  public static PolicyDefaultRecurringSchedule = {
    start_time: '10:00',
    end_time: '18:00',
    days_of_week: [
      1, 2, 3
    ],
    instance_min_count: 1,
    instance_max_count: 10,
    initial_min_instance_count: 5
  };
  public static PolicyDefaultSpecificDate = {
    start_date_time: format(setMinutes(setHours(addDays(new Date(), 1), 10), 0), AutoscalerConstants.MomentFormateDateTimeT),
    end_date_time: format(setMinutes(setHours(addDays(new Date(), 1), 18), 0), AutoscalerConstants.MomentFormateDateTimeT),
    instance_min_count: 1,
    instance_max_count: 10,
    initial_min_instance_count: 5
  };

  public static metricMap: { [metricName: string]: AppAutoscalerMetricMapInfo } = {
    memoryused: {
      unit_internal: 'MB',
      interval: 40,
    },
    memoryutil: {
      unit_internal: '%',
      interval: 40,
    },
    responsetime: {
      unit_internal: 'ms',
      interval: 40,
    },
    throughput: {
      unit_internal: 'rps',
      interval: 40,
    },
    cpu: {
      unit_internal: '%',
      interval: 40,
    },
    cpuutil: {
      unit_internal: '%',
      interval: 40,
    },
    disk: {
      unit_internal: 'MB',
      interval: 40,
    },
    diskutil: {
      unit_internal: '%',
      interval: 40,
    }
  };

  public static getMetricUnit(metricType: string, unit?: string) {
    if (AutoscalerConstants.metricMap[metricType]) {
      return AutoscalerConstants.metricMap[metricType].unit_internal;
    } else {
      return unit || '';
    }
  }

  // The name of a gauge, which draws `value` against `max`:
  // "memoryused: 30 MB of 100 MB" (WCAG 1.1.1).
  public static gaugeLabel(name: string, value: unknown, max: unknown, unit: string): string {
    if (value === undefined || value === null || max === undefined) {
      return `${name}: no value yet`;
    }
    const withUnit = (n: unknown) => unit === '%' ? `${n}%` : `${n} ${unit}`.trim();
    return `${name}: ${withUnit(Number(value))} of ${withUnit(max)}`;
  }

  public static getMetricThresholdMax(metricType: string): number | undefined {
    return AutoscalerConstants.MetricThresholdMax[metricType];
  }

  public static getMetricInterval(metricType: string) {
    if (AutoscalerConstants.metricMap[metricType]) {
      return AutoscalerConstants.metricMap[metricType].interval;
    } else {
      return 40;
    }
  }

  public static createMetricId(appGuid: string, metricType: string): string {
    return appGuid + ':' + metricType;
  }

  public static getMetricFromMetricId(metricId: string): string {
    return metricId.slice(metricId.indexOf(':') + 1, metricId.length);
  }
}

export const PolicyAlert = {
  alertInvalidPolicyMinimumRange: 'The Minimum Instance Count must be an integer no greater than the Maximum Instance Count.',
  alertInvalidPolicyMaximumRange: 'The Maximum Instance Count must be an integer no less than the Minimum Instance Count.',
  alertInvalidPolicyInitialMaximumRange:
    'The Initial Minimum Instance Count must be an integer between Minimum Instance Count and Maximum Instance Count.',
  alertInvalidPolicyTriggerMetricName: 'Invalid metric type name, only combination of letters, numbers and underlines "_" are allowed.',
  alertInvalidPolicyTriggerUpperThresholdRange: 'The Upper Threshold value must be an integer greater than the Lower Threshold value.',
  alertInvalidPolicyTriggerLowerThresholdRange: 'The Lower Threshold value must be an integer between 1 and (Upper Threshold-1).',
  alertInvalidPolicyTriggerThreshold100: 'The threshold must be an integer from 1 to 100 for cpu, cpuutil, diskutil and memoryutil, and from 1 to 2048 (MB) for disk.',
  alertInvalidPolicyTriggerStepPercentageRange: 'The Instance Step Up/Down percentage must be an integer greater than 1.',
  alertInvalidPolicyTriggerStepRange: 'The Instance Step Up/Down value must be an integer between 1 and (Maximum Instance-1).',
  alertInvalidPolicyTriggerBreachDurationRange:
    `The breach duration value must be an integer between ${AutoscalerConstants.PolicyDefaultSetting.breach_duration_secs_min} and
    ${AutoscalerConstants.PolicyDefaultSetting.breach_duration_secs_max} seconds.`,
  alertInvalidPolicyTriggerCooldownRange:
    `The cooldown period value must be an integer between ${AutoscalerConstants.PolicyDefaultSetting.cool_down_secs_min} and
    ${AutoscalerConstants.PolicyDefaultSetting.breach_duration_secs_max} seconds.`,
  alertInvalidPolicyScheduleDateBeforeNow: 'Start/End date should be after or equal to the current date.',
  alertInvalidPolicyScheduleEndDateBeforeStartDate: 'Start date must be earlier than the end date.',
  alertInvalidPolicyScheduleEndTimeBeforeStartTime: 'Start time must be earlier than the end time.',
  alertInvalidPolicyScheduleRepeatOn: 'Please select at least one "Repeat On" day.',
  alertInvalidPolicyScheduleEndDateTimeBeforeStartDateTime: 'Start date and time must be earlier than the end date and time.',
  alertInvalidPolicyScheduleStartDateTimeBeforeNow: 'Start date and time must be after or equal to the current date time.',
  alertInvalidPolicyScheduleEndDateTimeBeforeNow: 'End date and time must be after or equal to the current date and time.',
  alertInvalidPolicyScheduleRecurringConflict: 'This schedule overlaps another recurring schedule. Change its days, times or dates.',
  alertInvalidPolicyScheduleSpecificConflict: 'These dates overlap another specific date. Change the start or the end.',
  alertInvalidPolicyTriggerScheduleEmpty: 'At least one Scaling Rule or Schedule should be defined.',
};

// The autoscaler gives its reason in the body; the request's own message
// only names the URL and the status. Bodies (14.x and 15.x): {code, message}
// for most errors, [{context, description}] for a rejected policy,
// {error} for an app that is not bound, {error_message} for a bad request.
// Anything else, such as a proxy's HTML error page, is read as any other
// request's error is.
export function autoscalerErrorMessage(err: unknown): string {
  return autoscalerReason(err) ?? extractHttpErrorMessage(err);
}

// The reason from one of the autoscaler's own bodies, if it sent one.
export function autoscalerReason(err: unknown): string | undefined {
  const body = (err as HttpErrorResponse)?.error;
  if (Array.isArray(body)) {
    const reasons = body
      .filter(e => typeof e?.description === 'string')
      .map(e => {
        const field = typeof e.context === 'string' ? e.context.replace(/^\(root\)\.?/, '') : '';
        return field ? `${field}: ${e.description}` : e.description;
      });
    if (reasons.length) {
      return reasons.join('; ');
    }
  }
  for (const key of ['message', 'error', 'error_message']) {
    if (typeof body?.[key] === 'string') {
      return body[key];
    }
  }
  return undefined;
}

export function isEqual(a: any, b: any): boolean {
  if (typeof a !== typeof b) {
    return false;
  } else {
    if (typeof a === 'object') {
      if (Object.keys(a).length !== Object.keys(b).length) {
        return false;
      }
      let equal = true;
      Object.keys(a).map((key) => {
        equal = equal && isEqual(a[key], b[key]);
      });
      return equal;
    } else {
      return JSON.stringify(a) === JSON.stringify(b);
    }
  }
}

export function getScaleType(operator: string): string {
  if (AutoscalerConstants.LowerOperators.indexOf(operator) >= 0) {
    return 'lower';
  } else {
    return 'upper';
  }
}

export function getAdjustmentType(adjustment: string): string {
  return adjustment.indexOf('%') >= 0 ? 'percentage' : 'value';
}

export function buildLegendData(trigger: AppScalingTrigger): AppAutoscalerMetricLegend[] {
  const legendData: AppAutoscalerMetricLegend[] = [];
  let latestUl: AppScalingRule | null = null;
  if (trigger.upper && trigger.upper.length > 0) {
    const noLowerRule = !trigger.lower || trigger.lower.length === 0;
    latestUl = buildUpperLegendData(legendData, trigger.upper, noLowerRule);
  }
  if (trigger.lower && trigger.lower.length > 0) {
    buildLowerLegendData(legendData, trigger.lower, latestUl);
  }
  return legendData;
}

function getLegendName(currentRule: AppScalingRule, latestRule: AppScalingRule | null, singleRange: boolean, isLowerRule: boolean) {
  // strict: when singleRange is false the caller always provides a non-null
  // latestRule (the prior rule in the iteration); guard for the type-checker.
  if (singleRange || !latestRule) {
    const operator = isLowerRule ? getOppositeOperator(currentRule.operator) : currentRule.operator;
    return `${currentRule.metric_type} ${operator} ${currentRule.threshold}`;
  } else {
    return `${currentRule.threshold} ${getLeftOperator(currentRule.operator)} ${currentRule.
      metric_type} ${getRightOperator(latestRule.operator)} ${latestRule.threshold}`;
  }
}

function buildUpperLegendData(legendData: any, upper: AppScalingRule[], noLower: boolean): AppScalingRule {
  let latestUl: AppScalingRule | null = null;
  upper.forEach((item, index) => {
    const name = getLegendName(item, latestUl, index === 0, false);
    legendData.push({
      name,
      value: item.color
    });
    latestUl = item;
  });
  // strict: caller invokes this only when upper.length > 0, so the forEach above
  // runs at least once and the last element is the final latestUl.
  const lastUpper = upper[upper.length - 1];
  if (noLower) {
    legendData.push({
      name: `${upper[0].metric_type} ${getOppositeOperator(lastUpper.operator)} ${lastUpper.threshold}`,
      value: AutoscalerConstants.normalColor
    });
  }
  return lastUpper;
}

function buildLowerLegendData(
  legendData: AppAutoscalerMetricDataPoint[],
  lower: AppScalingRule[],
  latestUl: AppScalingRule | null
): AppScalingRule {
  lower.forEach((item, index) => {
    const isSingleRange = !latestUl || !latestUl.threshold;
    const name = getLegendName(item, latestUl, isSingleRange, true);
    legendData.push({
      name,
      // strict: for index > 0 latestUl was assigned a prior rule below, and rule
      // colors are populated by autoscaler-transform-policy before legends build.
      value: index === 0 ? AutoscalerConstants.normalColor : latestUl!.color!
    });
    latestUl = item;
  });
  // strict: caller invokes this only when lower.length > 0, so the forEach above
  // ran and latestUl is the last rule; its color is set by transform-policy.
  const lastLower = lower[lower.length - 1];
  legendData.push({
    name: `${lower[0].metric_type} ${lastLower.operator} ${lastLower.threshold}`,
    value: lastLower.color!
  });
  return lastLower;
}

function getOppositeOperator(operator: string): string {
  switch (operator) {
    case '>':
      return '<=';
    case '>=':
      return '<';
    case '<':
      return '>=';
    default:
      return '>';
  }
}

function getRightOperator(operator: string): string {
  switch (operator) {
    case '>':
      return '<=';
    case '>=':
      return '<';
    default:
      return operator;
  }
}

function getLeftOperator(operator: string): string {
  switch (operator) {
    case '>':
      return '<';
    case '>=':
      return '<=';
    case '<':
      return '<=';
    default:
      return '<';
  }
}

export function shiftArray(array: number[], step: number): number[] {
  return array.map(value => value + step);
}
