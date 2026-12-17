import { Entity, Column, PrimaryGeneratedColumn, Index } from 'typeorm';

@Entity()
@Index(['sessionId', 'ts'])
export class Log {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  sessionId: string;

  @Index()
  @Column()
  ts: string;

  @Column()
  level: string;

  @Column('text')
  msg: string;
}
