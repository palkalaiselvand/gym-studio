import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveClassSchedule } from '../src/components/member/LiveClassSchedule';
import { apiService } from '../src/services/apiService';
import type { ScheduledClass } from '../src/types';
import { makeStudio } from './helpers';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const cls: ScheduledClass = { ...makeStudio().classes[0], name: 'Flow', spotsLeft: 4 };

function renderSchedule() {
  const props = {
    bookedClassIds: [], waitlistedClassIds: [], bookingDisabled: false, highIntensityRestricted: false,
    onBookClass: vi.fn().mockResolvedValue(true), onCancelClass: vi.fn().mockResolvedValue(true),
    onJoinWaitlist: vi.fn().mockResolvedValue(true), onLeaveWaitlist: vi.fn().mockResolvedValue(true)
  };
  return { props, ...render(<LiveClassSchedule {...props} />) };
}

beforeEach(() => {
  vi.spyOn(apiService, 'getClasses').mockResolvedValue([cls]);
  vi.spyOn(apiService, 'getCancelledClasses').mockResolvedValue([]);
});

describe('LiveClassSchedule', () => {
  it('says why the classes could not be loaded, and tries again', async () => {
    vi.mocked(apiService.getClasses).mockRejectedValueOnce(new Error('The studio service did not answer in time.')).mockRejectedValueOnce('boom');
    renderSchedule();
    expect(screen.getByText('Loading classes…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('The studio service did not answer in time.');
    expect(screen.queryByText('Loading classes…')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The class list could not be loaded.'));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Flow')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the list it has when a reload fails, and says it may be out of date', async () => {
    const { props } = renderSchedule();
    await screen.findByText('Flow');
    vi.mocked(apiService.getClasses).mockRejectedValueOnce(new Error('Offline.'));
    await userEvent.click(screen.getByRole('button', { name: 'Book Spot' }));
    expect(props.onBookClass).toHaveBeenCalledWith(cls.id, 'Flow');
    expect(await screen.findByRole('alert')).toHaveTextContent('This list may be out of date. Offline.');
    expect(screen.getByText('Flow')).toBeInTheDocument();
  });

  it('tells a member about cancelled classes they hold a place in, and lets them give it up', async () => {
    vi.mocked(apiService.getCancelledClasses).mockResolvedValueOnce([
      { classId: 'C-BOOKED', name: 'Dawn Spin', status: 'booked' }, { classId: 'C-WAITING', name: 'Night Yoga', status: 'waiting' }
    ]).mockResolvedValueOnce([{ classId: 'C-WAITING', name: 'Night Yoga', status: 'waiting' }]);
    const { props } = renderSchedule();
    const [booked, waiting] = await screen.findAllByRole('status');
    expect(booked).toHaveTextContent('The studio has cancelled Dawn Spin. Your booking is kept in case the class comes back.');
    expect(waiting).toHaveTextContent('The studio has cancelled Night Yoga. Your place on its waitlist is kept');
    await userEvent.click(screen.getByRole('button', { name: 'Remove my booking for Dawn Spin' }));
    expect(props.onCancelClass).toHaveBeenCalledWith('C-BOOKED', 'Dawn Spin');
    await waitFor(() => expect(screen.getAllByRole('status')).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Leave the waitlist for Night Yoga' }));
    expect(props.onLeaveWaitlist).toHaveBeenCalledWith('C-WAITING', 'Night Yoga');
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('ignores answers that arrive after it closed', async () => {
    const [late, failed] = [deferred<ScheduledClass[]>(), deferred<ScheduledClass[]>()];
    vi.mocked(apiService.getClasses).mockReturnValueOnce(late.promise).mockReturnValueOnce(failed.promise);
    renderSchedule().unmount();
    renderSchedule().unmount();
    await act(async () => { late.resolve([cls]); failed.reject(new Error('late')); });
    expect(screen.queryByText('Flow')).not.toBeInTheDocument();
  });
});
