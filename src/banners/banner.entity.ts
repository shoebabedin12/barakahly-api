import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** True when the banner's schedule (if any) includes `now`. Status is checked separately. */
export function isBannerInSchedule(
  banner: Pick<Banner, 'startsAt' | 'endsAt'>,
  now: Date = new Date(),
): boolean {
  if (banner.startsAt && banner.startsAt > now) return false;
  if (banner.endsAt && banner.endsAt <= now) return false;
  return true;
}

/** Home page hero slides. */
@Entity('banners')
export class Banner {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar' })
  title: string;

  @Column({ type: 'varchar', nullable: true })
  subtitle: string | null;

  /** Path under storage/app/public (banners/...). */
  @Column({ type: 'varchar' })
  image: string;

  @Column({ type: 'varchar', default: 'hero' })
  position: string;

  @Column({ name: 'button_text', type: 'varchar', nullable: true })
  buttonText: string | null;

  @Column({ name: 'button_link', type: 'varchar', nullable: true })
  buttonLink: string | null;

  @Column({ name: 'sort_order', type: 'int', default: 0 })
  sortOrder: number;

  @Column({ type: 'boolean', default: true })
  status: boolean;

  /** Shown from this moment on; null = no start limit. */
  @Column({ name: 'starts_at', type: 'timestamp', nullable: true })
  startsAt: Date | null;

  /** Hidden automatically from this moment on; null = never ends. */
  @Column({ name: 'ends_at', type: 'timestamp', nullable: true })
  endsAt: Date | null;

  @Column({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}
