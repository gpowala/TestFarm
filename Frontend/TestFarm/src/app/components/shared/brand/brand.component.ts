import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * The TestFarm lockup: a farm of machines (nine nodes, one of them lit) and the
 * name. Used in the sidebar and on the sign-in pages; the host is
 * `display: contents`, so the parent (.brand) lays the two parts out.
 */
@Component({
  selector: 'app-brand',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg class="brand-mark" viewBox="0 0 28 28" fill="currentColor" aria-hidden="true">
      <rect x="1" y="1" width="7" height="7" rx="2"/><rect x="10.5" y="1" width="7" height="7" rx="2" opacity=".55"/><rect x="20" y="1" width="7" height="7" rx="2" opacity=".3"/>
      <rect x="1" y="10.5" width="7" height="7" rx="2" opacity=".55"/><rect class="spark" x="10.5" y="10.5" width="7" height="7" rx="2"/><rect x="20" y="10.5" width="7" height="7" rx="2" opacity=".55"/>
      <rect x="1" y="20" width="7" height="7" rx="2" opacity=".3"/><rect x="10.5" y="20" width="7" height="7" rx="2" opacity=".55"/><rect x="20" y="20" width="7" height="7" rx="2"/>
    </svg>
    <span class="brand-name">Test<span>Farm</span></span>
  `,
  styles: [':host { display: contents; }']
})
export class BrandComponent {}
