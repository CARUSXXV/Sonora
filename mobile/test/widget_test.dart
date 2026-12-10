import 'package:flutter_test/flutter_test.dart';
import 'package:sonora/models/playlist.dart';
import 'package:sonora/models/track.dart';
import 'package:sonora/services/db_service.dart';
import 'package:sonora/services/youtube_service.dart';

void main() {
  group('Track model', () {
    test('formats duration correctly for seconds, minutes and hours', () {
      expect(Track.formatDuration(0), '0:00');
      expect(Track.formatDuration(5), '0:05');
      expect(Track.formatDuration(185), '3:05');
      expect(Track.formatDuration(3665), '1:01:05');
    });

    test('serializes to and from map preserving offline fields', () {
      const track = Track(
        id: 'abc123',
        title: 'Test Song',
        artist: 'Test Artist',
        durationSec: 210,
        thumbnail: 'https://example.com/thumb.jpg',
        localPath: '/data/sonora_audio/abc123.m4a',
        sizeBytes: 4096000,
      );

      final restored = Track.fromMap(track.toMap());
      expect(restored.id, track.id);
      expect(restored.title, track.title);
      expect(restored.artist, track.artist);
      expect(restored.durationSec, track.durationSec);
      expect(restored.thumbnail, track.thumbnail);
      expect(restored.localPath, track.localPath);
      expect(restored.sizeBytes, track.sizeBytes);
      expect(restored.isDownloaded, isTrue);
    });

    test('copyWith clears localPath and sizeBytes when requested', () {
      const track = Track(
        id: 'abc123',
        title: 'Test Song',
        artist: 'Test Artist',
        durationSec: 210,
        thumbnail: '',
        localPath: '/tmp/a.m4a',
        sizeBytes: 100,
      );

      final cleared = track.copyWith(
        clearLocalPath: true,
        clearSizeBytes: true,
      );
      expect(cleared.localPath, isNull);
      expect(cleared.sizeBytes, isNull);
      expect(cleared.isDownloaded, isFalse);
    });
  });

  group('Playlist model', () {
    test('computes offlineCount, isFullyOffline and coverUrl', () {
      const t1 = Track(
        id: '1',
        title: 'One',
        artist: 'A',
        durationSec: 120,
        thumbnail: 'https://img/1.jpg',
        localPath: '/tmp/1.m4a',
        sizeBytes: 1000,
      );
      const t2 = Track(
        id: '2',
        title: 'Two',
        artist: 'B',
        durationSec: 180,
        thumbnail: 'https://img/2.jpg',
      );

      const partial = Playlist(
        id: 'PL1',
        title: 'Mix',
        url: 'https://music.youtube.com/playlist?list=PL1',
        createdAt: 1000,
        trackIds: ['1', '2'],
        tracks: [t1, t2],
      );

      expect(partial.trackCount, 2);
      expect(partial.offlineCount, 1);
      expect(partial.isFullyOffline, isFalse);
      expect(partial.coverUrl, 'https://img/1.jpg');

      final full = partial.copyWith(
        tracks: [t1, t2.copyWith(localPath: '/tmp/2.m4a', sizeBytes: 2000)],
      );
      expect(full.offlineCount, 2);
      expect(full.isFullyOffline, isTrue);
    });
  });

  group('YoutubeService URL parsing', () {
    test('extracts playlist ID from youtube, music.youtube and youtu.be URLs', () {
      expect(
        YoutubeService.extractPlaylistId(
          'https://music.youtube.com/playlist?list=PL12345_abc',
        ),
        'PL12345_abc',
      );
      expect(
        YoutubeService.extractPlaylistId(
          'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDCLAK5uy_xyz',
        ),
        'RDCLAK5uy_xyz',
      );
      expect(
        YoutubeService.extractPlaylistId(
          'https://youtu.be/dQw4w9WgXcQ?list=PL999',
        ),
        'PL999',
      );
      expect(
        YoutubeService.extractPlaylistId('https://example.com/playlist?list=PL1'),
        isNull,
      );
      expect(YoutubeService.extractPlaylistId(''), isNull);
    });
  });

  group('StorageStats formatting', () {
    test('formats bytes into KB, MB and GB', () {
      expect(const StorageStats(totalBytes: 0, trackCount: 0).formattedSize, '0 MB');
      expect(const StorageStats(totalBytes: 512 * 1024, trackCount: 1).formattedSize, '512 KB');
      expect(const StorageStats(totalBytes: 15 * 1024 * 1024, trackCount: 3).formattedSize, '15.0 MB');
      expect(const StorageStats(totalBytes: 2 * 1024 * 1024 * 1024, trackCount: 50).formattedSize, '2.00 GB');
    });
  });
}
