// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

#import <Foundation/Foundation.h>
#import <ImageCaptureCore/ImageCaptureCore.h>
#include <dispatch/dispatch.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

static const uint16_t kOmPtpGetConnectPcInfo = 0x94C0;
static const uint16_t kOmPtpSetConnectPcInfo = 0x94BF;
static const uint16_t kOmPtpClearConnectPcInfo = 0x94C1;
static const uint16_t kPtpResponseOk = 0x2001;

static const int32_t kRcOk = 0;
static const int32_t kRcNoCamera = 1;
static const int32_t kRcUsbIo = 2;

static const size_t kMaxSlotPayload = 128;

typedef NS_ENUM(NSInteger, ImmageOmUsbOp) {
    ImmageOmUsbOpReadAll = 0,
    ImmageOmUsbOpWrite = 1,
    ImmageOmUsbOpClear = 2,
};

typedef NS_ENUM(NSInteger, ImmageOmUsbStep) {
    ImmageOmUsbStepIdle = 0,
    ImmageOmUsbStepReadSlot,
    ImmageOmUsbStepWriteSlot,
    ImmageOmUsbStepReadbackWrite,
    ImmageOmUsbStepClearSlot,
    ImmageOmUsbStepVerifyClear,
};

static BOOL is_om_camera(ICDevice *device) {
    if (![device isKindOfClass:[ICCameraDevice class]]) {
        return NO;
    }
    ICCameraDevice *camera = (ICCameraDevice *)device;
    int vid = camera.usbVendorID;
    return vid == 0x33a2 || vid == 0x07b4;
}

@class ImmageOmUsbSession;

// Persistent process-wide browser on the main queue.
// Creating and stopping a fresh ICDeviceBrowser per call misses already-attached
// USB cameras on subsequent operations in macOS ImageCaptureCore.
@interface ImmageOmUsbBrowser : NSObject <ICDeviceBrowserDelegate>
@property (nonatomic, strong) ICDeviceBrowser *browser;
@property (nonatomic, assign) BOOL started;
@property (nonatomic, strong, nullable) ICCameraDevice *attachedCamera;
@property (nonatomic, weak, nullable) ImmageOmUsbSession *waitingSession;
@end

// All mutable state on ImmageOmUsbSession is accessed exclusively on the main queue.
// The calling spawn_blocking thread waits on doneSem and reads outputs only after
// cleanup has completed on the main queue.
@interface ImmageOmUsbSession : NSObject <ICDeviceDelegate>

@property (nonatomic, assign) ImmageOmUsbOp op;
@property (nonatomic, assign) ImmageOmUsbStep step;
@property (nonatomic, strong, nullable) ICCameraDevice *activeCamera;
@property (nonatomic, assign) BOOL opening;
@property (nonatomic, assign) BOOL sessionOpen;
@property (nonatomic, assign) BOOL finished;
@property (nonatomic, assign) uint32_t txId;
@property (nonatomic, assign) int32_t pendingResult;
@property (nonatomic, assign) int32_t result;
@property (nonatomic, strong) dispatch_semaphore_t doneSem;

// Read-all outputs (owned by caller, written only before finished == YES)
@property (nonatomic, assign) char *nameBuf;
@property (nonatomic, assign) size_t nameCap;
@property (nonatomic, assign) uint8_t (*slotsBuf)[128];
@property (nonatomic, assign) size_t *slotsLen;
@property (nonatomic, assign) uint8_t currentReadSlot;

// Write / clear inputs & outputs
@property (nonatomic, assign) uint8_t targetSlot;
@property (nonatomic, copy, nullable) NSData *writePayload;
@property (nonatomic, assign) uint8_t *readbackBuf;
@property (nonatomic, assign) size_t readbackCap;
@property (nonatomic, assign) size_t *readbackLen;

- (void)attachCameraOnMain:(ICCameraDevice *)camera;

@end

@implementation ImmageOmUsbBrowser

+ (instancetype)shared {
    static ImmageOmUsbBrowser *instance = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        instance = [[ImmageOmUsbBrowser alloc] init];
    });
    return instance;
}

- (instancetype)init {
    self = [super init];
    if (self != nil) {
        _browser = [[ICDeviceBrowser alloc] init];
        _browser.delegate = self;
        _browser.browsedDeviceTypeMask = (ICDeviceTypeMask)((NSUInteger)ICDeviceTypeMaskCamera | (NSUInteger)ICDeviceLocationTypeMaskLocal);
    }
    return self;
}

- (void)ensureStartedOnMain {
    if (!self.started) {
        self.started = YES;
        [self.browser start];
    }
}

- (nullable ICCameraDevice *)findAttachedCameraOnMain {
    for (ICDevice *device in self.browser.devices) {
        if (is_om_camera(device)) {
            ICCameraDevice *camera = (ICCameraDevice *)device;
            self.attachedCamera = camera;
            return camera;
        }
    }
    self.attachedCamera = nil;
    return nil;
}

- (void)deviceBrowser:(ICDeviceBrowser *)browser didAddDevice:(ICDevice *)device moreComing:(BOOL)moreComing {
    (void)browser;
    (void)moreComing;
    dispatch_block_t handle = ^{
        if (!is_om_camera(device)) {
            return;
        }
        ICCameraDevice *camera = (ICCameraDevice *)device;
        self.attachedCamera = camera;
        ImmageOmUsbSession *session = self.waitingSession;
        if (session != nil && !session.finished && !session.opening) {
            self.waitingSession = nil;
            [session attachCameraOnMain:camera];
        }
    };
    if ([NSThread isMainThread]) {
        handle();
    } else {
        dispatch_async(dispatch_get_main_queue(), handle);
    }
}

- (void)deviceBrowser:(ICDeviceBrowser *)browser didRemoveDevice:(ICDevice *)device moreGoing:(BOOL)moreGoing {
    (void)browser;
    (void)moreGoing;
    dispatch_block_t handle = ^{
        if (device == self.attachedCamera) {
            self.attachedCamera = nil;
        }
    };
    if ([NSThread isMainThread]) {
        handle();
    } else {
        dispatch_async(dispatch_get_main_queue(), handle);
    }
}

@end

@implementation ImmageOmUsbSession

- (instancetype)initWithOp:(ImmageOmUsbOp)op {
    self = [super init];
    if (self != nil) {
        _op = op;
        _step = ImmageOmUsbStepIdle;
        _txId = 1;
        _pendingResult = -1;
        _result = kRcNoCamera;
        _doneSem = dispatch_semaphore_create(0);
    }
    return self;
}

- (void)runOnMain:(dispatch_block_t)block {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_async(dispatch_get_main_queue(), block);
    }
}

- (void)detachCameraOnMain {
    if ([ImmageOmUsbBrowser shared].waitingSession == self) {
        [ImmageOmUsbBrowser shared].waitingSession = nil;
    }
    if (self.activeCamera != nil && self.activeCamera.delegate == self) {
        self.activeCamera.delegate = nil;
    }
}

- (void)finishOnMainWithResult:(int32_t)rc {
    if (self.finished) {
        return;
    }
    self.finished = YES;
    self.result = rc;
    [self detachCameraOnMain];
    dispatch_semaphore_signal(self.doneSem);
}

- (void)closeOnMainWithResult:(int32_t)rc {
    if (self.finished) {
        return;
    }
    self.pendingResult = rc;
    if (self.sessionOpen && self.activeCamera != nil) {
        [self.activeCamera requestCloseSession];
    } else {
        [self finishOnMainWithResult:rc];
    }
}

- (void)startOperationOnMain {
    switch (self.op) {
        case ImmageOmUsbOpReadAll:
            self.currentReadSlot = 0;
            self.step = ImmageOmUsbStepReadSlot;
            [self sendPtpOnMainOpcode:kOmPtpGetConnectPcInfo param1:0 outData:nil];
            break;
        case ImmageOmUsbOpWrite:
            self.step = ImmageOmUsbStepWriteSlot;
            [self sendPtpOnMainOpcode:kOmPtpSetConnectPcInfo param1:self.targetSlot outData:self.writePayload];
            break;
        case ImmageOmUsbOpClear:
            self.step = ImmageOmUsbStepClearSlot;
            [self sendPtpOnMainOpcode:kOmPtpClearConnectPcInfo param1:self.targetSlot outData:nil];
            break;
    }
}

- (void)attachCameraOnMain:(ICCameraDevice *)camera {
    if (self.finished || self.opening) {
        return;
    }
    self.opening = YES;
    self.activeCamera = camera;
    if (self.op == ImmageOmUsbOpReadAll && self.nameBuf != NULL && self.nameCap > 0) {
        const char *utf8 = (camera.name ?: @"").UTF8String;
        if (utf8 != NULL) {
            strlcpy(self.nameBuf, utf8, self.nameCap);
        } else {
            self.nameBuf[0] = '\0';
        }
    }
    camera.delegate = self;
    if (camera.hasOpenSession) {
        self.sessionOpen = YES;
        [self startOperationOnMain];
    } else {
        [camera requestOpenSession];
    }
}

- (void)sendPtpOnMainOpcode:(uint16_t)opcode param1:(uint32_t)param1 outData:(nullable NSData *)outData {
    ICCameraDevice *camera = self.activeCamera;
    if (camera == nil) {
        [self finishOnMainWithResult:kRcUsbIo];
        return;
    }

    uint32_t tx = self.txId++;
    uint8_t cmdBytes[16];
    // 16-byte PTP command container: len(4), type=1(2), code(2), txId(4), param1(4)
    cmdBytes[0] = 16;
    cmdBytes[1] = 0;
    cmdBytes[2] = 0;
    cmdBytes[3] = 0;
    cmdBytes[4] = 1;
    cmdBytes[5] = 0;
    cmdBytes[6] = (uint8_t)(opcode & 0xff);
    cmdBytes[7] = (uint8_t)((opcode >> 8) & 0xff);
    cmdBytes[8] = (uint8_t)(tx & 0xff);
    cmdBytes[9] = (uint8_t)((tx >> 8) & 0xff);
    cmdBytes[10] = (uint8_t)((tx >> 16) & 0xff);
    cmdBytes[11] = (uint8_t)((tx >> 24) & 0xff);
    cmdBytes[12] = (uint8_t)(param1 & 0xff);
    cmdBytes[13] = (uint8_t)((param1 >> 8) & 0xff);
    cmdBytes[14] = (uint8_t)((param1 >> 16) & 0xff);
    cmdBytes[15] = (uint8_t)((param1 >> 24) & 0xff);

    NSData *cmd = [NSData dataWithBytes:cmdBytes length:sizeof(cmdBytes)];
    [camera requestSendPTPCommand:cmd
                          outData:outData
              sendCommandDelegate:self
           didSendCommandSelector:@selector(didSendPTPCommand:inData:response:error:contextInfo:)
                      contextInfo:NULL];
}

- (void)didRemoveDevice:(ICDevice *)device {
    [self runOnMain:^{
        if ([ImmageOmUsbBrowser shared].attachedCamera == device) {
            [ImmageOmUsbBrowser shared].attachedCamera = nil;
        }
        if (self.finished) {
            return;
        }
        if (device == self.activeCamera || self.opening) {
            self.sessionOpen = NO;
            int32_t rc = (self.pendingResult >= 0) ? self.pendingResult : kRcUsbIo;
            [self finishOnMainWithResult:rc];
        }
    }];
}

- (void)device:(ICDevice *)device didOpenSessionWithError:(nullable NSError *)error {
    [self runOnMain:^{
        if (self.finished) {
            return;
        }
        if (error != nil || ![device isKindOfClass:[ICCameraDevice class]]) {
            self.opening = NO;
            self.sessionOpen = NO;
            [self finishOnMainWithResult:kRcUsbIo];
            return;
        }

        self.activeCamera = (ICCameraDevice *)device;
        self.sessionOpen = YES;
        [self startOperationOnMain];
    }];
}

- (void)device:(ICDevice *)device didCloseSessionWithError:(nullable NSError *)error {
    (void)device;
    [self runOnMain:^{
        self.sessionOpen = NO;
        if (self.finished) {
            return;
        }
        int32_t rc = (self.pendingResult >= 0) ? self.pendingResult : (error == nil ? kRcOk : kRcUsbIo);
        [self finishOnMainWithResult:rc];
    }];
}

- (void)didSendPTPCommand:(NSData *)command
                   inData:(nullable NSData *)inData
                 response:(nullable NSData *)response
                    error:(nullable NSError *)error
              contextInfo:(nullable void *)contextInfo {
    (void)command;
    (void)contextInfo;
    [self runOnMain:^{
        if (self.finished) {
            return;
        }

        if (error != nil || response == nil || response.length < 8) {
            [self closeOnMainWithResult:kRcUsbIo];
            return;
        }

        const uint8_t *resp = (const uint8_t *)response.bytes;
        uint16_t status = (uint16_t)resp[6] | ((uint16_t)resp[7] << 8);
        if (status != kPtpResponseOk) {
            [self closeOnMainWithResult:kRcUsbIo];
            return;
        }

        switch (self.step) {
            case ImmageOmUsbStepReadSlot: {
                if (inData == nil || inData.length == 0 || inData.length > kMaxSlotPayload) {
                    [self closeOnMainWithResult:kRcUsbIo];
                    return;
                }
                uint8_t slot = self.currentReadSlot;
                memcpy(self.slotsBuf[slot], inData.bytes, inData.length);
                self.slotsLen[slot] = inData.length;
                slot += 1;
                if (slot < 4) {
                    self.currentReadSlot = slot;
                    [self sendPtpOnMainOpcode:kOmPtpGetConnectPcInfo param1:slot outData:nil];
                } else {
                    [self closeOnMainWithResult:kRcOk];
                }
                break;
            }
            case ImmageOmUsbStepWriteSlot:
                self.step = ImmageOmUsbStepReadbackWrite;
                [self sendPtpOnMainOpcode:kOmPtpGetConnectPcInfo param1:self.targetSlot outData:nil];
                break;
            case ImmageOmUsbStepReadbackWrite: {
                if (inData == nil || inData.length == 0 || inData.length > self.readbackCap) {
                    [self closeOnMainWithResult:kRcUsbIo];
                    return;
                }
                memcpy(self.readbackBuf, inData.bytes, inData.length);
                *self.readbackLen = inData.length;
                [self closeOnMainWithResult:kRcOk];
                break;
            }
            case ImmageOmUsbStepClearSlot:
                self.step = ImmageOmUsbStepVerifyClear;
                [self sendPtpOnMainOpcode:kOmPtpGetConnectPcInfo param1:self.targetSlot outData:nil];
                break;
            case ImmageOmUsbStepVerifyClear: {
                static const uint8_t kEmptySlot[6] = { 0x01, 0x00, 0x00, 0x00, 0x00, 0x00 };
                if (inData == nil || inData.length != sizeof(kEmptySlot) ||
                    memcmp(inData.bytes, kEmptySlot, sizeof(kEmptySlot)) != 0) {
                    [self closeOnMainWithResult:kRcUsbIo];
                    return;
                }
                [self closeOnMainWithResult:kRcOk];
                break;
            }
            case ImmageOmUsbStepIdle:
                [self closeOnMainWithResult:kRcUsbIo];
                break;
        }
    }];
}

@end

static int32_t run_usb_session(ImmageOmUsbSession *session, uint32_t timeout_ms) {
    @autoreleasepool {
        // Must never be called on the main thread (Rust calls us from spawn_blocking).
        if ([NSThread isMainThread]) {
            return kRcUsbIo;
        }

        dispatch_async(dispatch_get_main_queue(), ^{
            ImmageOmUsbBrowser *shared = [ImmageOmUsbBrowser shared];
            [shared ensureStartedOnMain];
            ICCameraDevice *camera = [shared findAttachedCameraOnMain];
            if (camera != nil) {
                [session attachCameraOnMain:camera];
            } else {
                shared.waitingSession = session;
            }
        });

        dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)timeout_ms * (int64_t)NSEC_PER_MSEC);
        long timedOut = dispatch_semaphore_wait(session.doneSem, deadline);

        __block int32_t finalRc = kRcUsbIo;
        if (timedOut == 0) {
            dispatch_sync(dispatch_get_main_queue(), ^{
                finalRc = session.result;
            });
            return finalRc;
        }

        // Timed out: close any open session and guarantee no callbacks write to
        // caller buffers after we return.
        dispatch_sync(dispatch_get_main_queue(), ^{
            if (session.finished) {
                finalRc = session.result;
                return;
            }
            session.finished = YES;
            if (session.sessionOpen && session.activeCamera != nil) {
                [session.activeCamera requestCloseSession];
            }
            [session detachCameraOnMain];
            if (session.pendingResult >= 0) {
                finalRc = session.pendingResult;
            } else {
                finalRc = session.opening ? kRcUsbIo : kRcNoCamera;
            }
        });
        return finalRc;
    }
}

int32_t immage_om_usb_read_slots(
    uint32_t timeout_ms,
    char *name_buf,
    size_t name_cap,
    uint8_t slots_buf[4][128],
    size_t slots_len[4]
) {
    if (name_buf == NULL || name_cap == 0 || slots_buf == NULL || slots_len == NULL) {
        return kRcUsbIo;
    }
    name_buf[0] = '\0';
    for (size_t i = 0; i < 4; i++) {
        slots_len[i] = 0;
    }

    ImmageOmUsbSession *session = [[ImmageOmUsbSession alloc] initWithOp:ImmageOmUsbOpReadAll];
    session.nameBuf = name_buf;
    session.nameCap = name_cap;
    session.slotsBuf = slots_buf;
    session.slotsLen = slots_len;
    return run_usb_session(session, timeout_ms);
}

int32_t immage_om_usb_write_slot(
    uint32_t timeout_ms,
    uint8_t slot_index,
    const uint8_t *payload,
    size_t payload_len,
    uint8_t *readback_buf,
    size_t readback_cap,
    size_t *readback_len
) {
    if (slot_index >= 4 || payload == NULL || payload_len == 0 ||
        readback_buf == NULL || readback_cap == 0 || readback_len == NULL) {
        return kRcUsbIo;
    }
    *readback_len = 0;

    ImmageOmUsbSession *session = [[ImmageOmUsbSession alloc] initWithOp:ImmageOmUsbOpWrite];
    session.targetSlot = slot_index;
    session.writePayload = [NSData dataWithBytes:payload length:payload_len];
    session.readbackBuf = readback_buf;
    session.readbackCap = readback_cap;
    session.readbackLen = readback_len;
    return run_usb_session(session, timeout_ms);
}

int32_t immage_om_usb_clear_slot(uint32_t timeout_ms, uint8_t slot_index) {
    if (slot_index >= 4) {
        return kRcUsbIo;
    }

    ImmageOmUsbSession *session = [[ImmageOmUsbSession alloc] initWithOp:ImmageOmUsbOpClear];
    session.targetSlot = slot_index;
    return run_usb_session(session, timeout_ms);
}
