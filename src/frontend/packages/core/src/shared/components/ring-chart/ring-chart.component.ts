import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, input } from '@angular/core';

import { ChartConfiguration } from 'chart.js';
import { BaseChartDirective } from 'ng2-charts';

@Component({
  selector: 'app-ring-chart',
  templateUrl: './ring-chart.component.html',
  styleUrls: ['./ring-chart.component.scss'],
  encapsulation: ViewEncapsulation.None,
  standalone: true,
  imports: [
    BaseChartDirective
],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class RingChartComponent {

  readonly chartOptions: any = {
    responsive: true,
    maintainAspectRatio: false,
    cutout: '70%',
    plugins: {
      legend: {
        display: false
      }
    }
  };

  // A missing value is read as an empty list
  readonly data = input<any[], any[] | null | undefined>([], { transform: data => data ?? [] });
  readonly label = input('Total');
  // The color of each value, by the value's name. A value without one is gray.
  readonly customColors = input<{ name: string; value: string; }[]>([]);

  readonly colors = computed(() => {
    const customColors = this.customColors();
    const defaultColors = ['#5AA454', '#A10A28', '#C7B42C', '#AAAAAA'];
    return this.data().map((item, i) => customColors.length
      ? customColors.find(color => color.name === item.name)?.value ?? '#808080'
      : defaultColors[i % defaultColors.length]);
  });

  readonly chartData = computed<ChartConfiguration['data']>(() => ({
    labels: this.data().map(item => item.name),
    datasets: [{
      data: this.data().map(item => item.value),
      backgroundColor: this.colors()
    }]
  }));

  readonly total = computed(() => this.data().reduce((sum, item) => sum + item.value, 0));

}
