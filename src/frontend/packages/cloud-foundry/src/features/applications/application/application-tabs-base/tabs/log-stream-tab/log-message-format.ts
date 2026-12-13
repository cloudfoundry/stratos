import { format } from 'date-fns';

import { AnsiColorizer } from '@stratosui/core';
import type { LogItem } from './log-stream-tab.component';

/**
 * One CF log message as a log viewer line: time, coloured source, and the
 * message (red and bold for stderr).
 */
export function formatLogItem(item: LogItem, colorizer: AnsiColorizer): string {
  // CF timestamps are in nanoseconds
  const timeStamp = format(new Date(Math.round(item.timestamp / 1000000)), 'HH:mm:ss.SSS');
  const sourceColour = /APP/.test(item.source_type) ? 'green' : 'yellow';
  const messageSource = colorizer.colorize('[' + item.source_type + '.' + item.source_instance + ']', sourceColour, true);
  // An empty colour and bold=false take colorize's no-style branch.
  const stderr = item.message_type === 2;
  const message = colorizer.colorize(decodeURIComponent(escape(atob(item.message))), stderr ? 'red' : '', stderr) + '\n';
  return timeStamp + ': ' + messageSource + ' ' + message;
}
