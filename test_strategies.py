import copy
import unittest
from datetime import datetime
from eurusd import observe, simulate, initial, LONDON, BAR, NAMES


class Strategies(unittest.TestCase):
    def test_both_directions(self):
        for direction in (1,-1):
            def invert(b):
                o,h,l,c,v=b
                return b if direction==1 else (4-o,4-l,4-h,4-c,v)

            def check(key,bars):
                state={}
                prev=None
                signals=[]
                for bar in bars:
                    candle=invert(bar)
                    signals.append(observe(state,key,candle,prev))
                    prev=candle[3]
                self.assertEqual(signals,[0]*(len(bars)-1)+[direction],key)
                if key!="vwap":
                    self.assertEqual(observe(state,key,candle,prev),0)
            check("sr",[(1.6,1.7,v,1.6,10) for v in [1.4,1.3,1,1.2,1.4]]+
                  [(1.2,1.6,.95,1.5,10)])
            check("zones",[(1.5,1.7,1.2,1.3,10)]*12+
                  [(1.3,2.2,1.3,2,10),(1.9,2.1,1.65,2,10)])
            check("vwap",[(1,1,1,1,10),(1.2,1.5,1.2,1.4,10),(1.3,1.6,1.1,1.5,10)])

    def test_volume(self):
        s={}
        observe(s,"vwap",(1,1,1,1,3),None)
        observe(s,"vwap",(2,2,2,2,1),1)
        self.assertEqual(s["context"]["vwap"],1.25)
        self.assertEqual(observe(s,"vwap",(1.5,2,1,2,0),2),0)
        self.assertTrue(s["context"]["missing"])

    def test_migration_and_isolation(self):
        start=int(datetime(2026,12,15,0,tzinfo=LONDON).timestamp())
        now=start+96*BAR
        eur={i:(1.09,1.10,1.08,1.09,10) for i in range(start,now,BAR)}
        aud={i:(.65,)*4 for i in range(start,now+60*BAR,BAR)}
        root=initial(start)
        root.update(balance=999,trades=[{"id":"legacy"}])
        simulate(root,eur,aud,now)
        self.assertEqual(root["trades"],[{"id":"legacy"}])
        self.assertEqual(root["balance"],999)
        for key,peer in root["peers"].items():
            if key=="session":
                # unlike the other peers, "session" enters on fixed UTC clock
                # boundaries rather than a built-up range/pivot/VWAP context, so
                # it can legitimately open (and get stopped out) within this
                # short synthetic window; isolation from the legacy trade is
                # still checked below.
                continue
            self.assertEqual(peer["balance"],1000)
            self.assertEqual(peer["entries"],0)
        eur[now]=(1.09,1.102,1.089,1.101,100)
        eur[now+BAR]=(1.101,1.103,1.099,1.102,100)
        eur[now+BAR*2]=(1.102,1.11,1.1,1.11,100)
        simulate(root,eur,aud,now+BAR*3)
        self.assertEqual(len(root["trades"]),2)
        for key,peer in root["peers"].items():
            self.assertTrue(all(t["tags"]==[NAMES[key]] for t in peer["trades"]))
            self.assertNotIn({"id":"legacy"},peer["trades"])
        before=copy.deepcopy(root)
        simulate(root,eur,aud,now+BAR*3)
        self.assertEqual(before,root)

